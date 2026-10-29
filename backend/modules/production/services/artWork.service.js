const axios = require('axios');
const crypto = require('crypto');
const mongoose = require('mongoose');
const BaseService = require('../../../core/services').BaseService;
const ArtWork = require('../models').ArtWork;
const SalesOrderBooking = require('../../order/models').SalesOrderBooking;
const OrderReceived = require('../../order/models').OrderReceived;
const Foils = require('../../process_approval/models').Foils;
const Emboss = require('../../process_approval/models').Emboss;
const JobSheetPreparation = require('../models').JobSheetPreparation;
const JobCardGenerate = require('../../process_approval/models').JobCardGenerate;
const DieDrawing = require('../../process_approval/models').DieDrawing;
const PrintingPlate = require('../../process_approval/models').PrintingPlate;
const CoatingPlate = require('../../process_approval/models').CoatingPlate;
const ApiError = require('../../../core/utils/ApiError');
const logger = require('../../../core/utils/logger');
const { STATUS } = require('../../../core/config/constants');
const withTransaction = require('../../../core/utils/withTransaction');
const { MaterialRequisition, MaterialIssue } = require('../../inventory/models');
const { JobWorkChallan } = require('../../manufacturing/models');
const emailService = require('../../../utils/emailService');
const googleDriveService = require('../../../utils/googleDrive');
const notificationService = require('../../notification/services/notification.service');
const jobSheetBatchCache = new Map();
const JOB_SHEET_BATCH_CACHE_TTL_MS = 5000;

function generateChildThreadIndex(parentIndex) {
  if (!parentIndex) return null;
  const childBlock = crypto.randomBytes(5).toString('base64');
  return parentIndex + childBlock;
}

function generateEmailTrackingFooter(artWork, type) {
  return '';
}

function getBackendPublicUrl(baseUrl) {
  if (process.env.BACKEND_URL) return process.env.BACKEND_URL;
  if (process.env.PUBLIC_API_BASE_URL) return `${process.env.PUBLIC_API_BASE_URL}/api/public`;
  if (process.env.API_PUBLIC_URL) return `${process.env.API_PUBLIC_URL}/api/public`;
  if (process.env.BACKEND_PUBLIC_URL) return `${process.env.BACKEND_PUBLIC_URL}/api/public`;

  const cleanBaseUrl = baseUrl || '';
  if (cleanBaseUrl.includes('parthoffset.shridaay.com')) {
    if (cleanBaseUrl.includes('erpuat')) {
      return 'https://erpuatapi.parthoffset.shridaay.com/api/public';
    }
    return 'https://erpapi.parthoffset.shridaay.com/api/public';
  }

  return cleanBaseUrl.replace('3004', '4004') + '/api/public';
}

function resolveInternalAdminEmail() {
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_EMAIL.trim() !== '') {
    return process.env.ADMIN_EMAIL.trim();
  }
  const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || '';
  if (baseUrl.includes('erpuat') || process.env.VITE_ENV === 'local' || process.env.NODE_ENV !== 'production') {
    return 'it@shridaay.com';
  }
  return process.env.ARTWORK_SMTP_USER || 'designstudio@parthoffset.com';
}

function getSenderDomain() {
  const fromEmail = process.env.ARTWORK_MAIL_FROM_EMAIL || process.env.ARTWORK_SMTP_USER || process.env.MAIL_FROM_EMAIL || process.env.SMTP_USER || '';
  const match = fromEmail.match(/@([^>]+)/);
  if (match && match[1]) {
    return match[1].trim().toLowerCase();
  }
  const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || '';
  if (baseUrl.includes('parthoffset.shridaay.com') && !baseUrl.includes('erpuat')) {
    return 'parthoffset.com';
  }
  return 'shridaay.com';
}

function syncArtWorkStatus(doc) {
  if (!doc || !doc.versions || doc.versions.length === 0) return;
  if (doc.artWorkStatus === 'cancelled' || doc.status === 2 || doc.status === 3) return;

  const currentVer = doc.currentVersion || 1;
  const currentVerEntries = doc.versions.filter(v => v.versionNumber === currentVer);
  const targetEntries = currentVerEntries.length > 0 ? currentVerEntries : doc.versions;
  const latestVer = doc.versions[doc.versions.length - 1];

  // If markAsFinalRevision is true, artwork is Approved internally by admin (only when sendForApproval is not 'yes')
  const isSendForApprovalYes = doc.sendForApproval?.status === 'yes';
  if (isSendForApprovalYes) {
    if (doc.correctionInformation) doc.correctionInformation.markAsFinalRevision = false;
    if (doc.markAsFinalRevision !== undefined) doc.markAsFinalRevision = false;
  }
  const isFinalRevision = !isSendForApprovalYes && (doc.correctionInformation?.markAsFinalRevision === true || doc.markAsFinalRevision === true);
  if (isFinalRevision) {
    doc.isApprovalCancelled = false;
    doc.artWorkStatus = 'approved';
    if (latestVer && latestVer.versionNumber) {
      doc.currentVersion = latestVer.versionNumber;
    }
    return;
  }

  // Check if there was any cancellation in cancellationLogs
  const lastCancel = doc.cancellationLogs && doc.cancellationLogs.length > 0
    ? doc.cancellationLogs[doc.cancellationLogs.length - 1]
    : null;

  // Active decisions are decisions that occurred AFTER the latest cancellation
  const activeEntries = lastCancel
    ? targetEntries.filter(v => v.decisionAt && new Date(v.decisionAt) > new Date(lastCancel.cancelledAt))
    : targetEntries;

  // Find the latest active entry that has a completed client decision
  const entriesWithDecision = activeEntries.filter(v => v.clientDecision && v.clientDecision !== 'Pending');
  const latestDecidedEntry = entriesWithDecision.length > 0 ? entriesWithDecision[entriesWithDecision.length - 1] : null;

  // If latest cancellation moved the artwork to pending and no new send/decision has happened after it
  const isPendingAfterCancel = lastCancel && lastCancel.newStatus === 'pending' &&
    (!latestVer?.sentAt || new Date(lastCancel.cancelledAt) >= new Date(latestVer.sentAt));

  if (latestDecidedEntry) {
    // A concrete decision occurred after cancellation (or in normal flow)
    doc.isApprovalCancelled = false;
    const decision = latestDecidedEntry.clientDecision;
    if (decision === 'Approve' || decision === 'Approved') {
      doc.artWorkStatus = 'approved';
    } else if (decision === 'Need Correction') {
      doc.artWorkStatus = 'correction_required';
    } else if (decision === 'Reject' || decision === 'Rejected') {
      doc.artWorkStatus = 'rejected';
    }
  } else if (isPendingAfterCancel) {
    doc.isApprovalCancelled = false;
    doc.artWorkStatus = 'pending';
  } else if (doc.isApprovalCancelled || (lastCancel && lastCancel.newStatus === 'approval_pending')) {
    doc.artWorkStatus = 'approval_pending';
  } else if ((doc.sendForApproval?.status === 'yes' || doc.artWorkStatus === 'approval_pending') && latestVer && latestVer.sentAt && (latestVer.clientDecision === 'Pending' || !latestVer.clientDecision)) {
    doc.artWorkStatus = 'approval_pending';
  } else {
    doc.artWorkStatus = doc.artWorkStatus || 'pending';
  }

  if (latestVer && latestVer.versionNumber) {
    doc.currentVersion = latestVer.versionNumber;
  }
}

class ArtWorkService extends BaseService {
  constructor() {
    super(ArtWork, 'ArtWork', {
      // Deleted tab: deleted rows can be listed and opened (read-only), as before the merge
      showDeleted: true,
      searchFields: ['artWorkNo', 'sobNo', 'poNo', 'artWorkNumber', 'clientArtWorkNumber'],
      defaultPopulate: [
        { path: 'orderMode', select: 'name' },
        { path: 'client', select: 'name clientName gstNo mobile email' },
        { path: 'product', select: 'productName rate gsm size category' },
        { path: 'category', select: 'name' },
        { path: 'paperType', select: 'name paperTypeName' },
        {
          path: 'salesOrderBookingId',
          populate: [
            { path: 'client', select: 'name clientName gstNo mobile email' },
            { path: 'product', select: 'productName rate gsm size category' },
            { path: 'category', select: 'name categoryName' },
            { path: 'paperType', select: 'name paperTypeName' },
            { path: 'frontCoating', select: 'name' },
            { path: 'backCoating', select: 'name' },
            { path: 'printingFrontSide.pantoneInkCodes', select: 'name code materialName' },
            { path: 'printingBackSide.pantoneInkCodes', select: 'name code materialName' }
          ]
 
        },
        { path: 'sendForApproval.designerName', select: 'name userName email' },
        { path: 'versions.designerName', select: 'name userName email' },
        { path: 'correctionInformation.information.designerName', select: 'name userName email' },
        { path: 'correctionInformation.receivedDesinerName', select: 'name userName email' },
        { path: 'cancellationLogs.cancelledBy', select: 'name userName email' },
        { path: 'reminders.sentBy', select: 'name userName email' },
        { path: 'reminderLogs.sentBy', select: 'name userName email' },
        { path: 'createdBy', select: 'name userName email' },
        { path: 'updatedBy', select: 'name userName email' },
      ],
    });
  }

  _normalizeBaseUrl(value) {
    if (!value) return '';
    try {
      const url = new URL(String(value).trim());
      url.pathname = url.pathname.replace(/\/(admin|uploads)\/?$/i, '');
      return url.toString().replace(/\/$/, '');
    } catch (error) {
      return '';
    }
  }

  _isLocalhostUrl(value) {
    try {
      const { hostname } = new URL(value);
      return ['localhost', '127.0.0.1', '::1'].includes(hostname);
    } catch (error) {
      return true;
    }
  }

  _deriveApiBaseFromOrigin(origin) {
    if (!origin) return '';
    try {
      const url = new URL(origin);
      if (['localhost', '127.0.0.1', '::1'].includes(url.hostname)) return '';

      const parts = url.hostname.split('.');
      if (parts.length > 2 && !parts[0].toLowerCase().endsWith('api')) {
        parts[0] = `${parts[0]}api`;
        url.hostname = parts.join('.');
      }

      url.pathname = '';
      url.search = '';
      url.hash = '';
      return url.toString().replace(/\/$/, '');
    } catch (error) {
      return '';
    }
  }

  _defaultPublicApiBaseUrl() {
    return process.env.NODE_ENV === 'production'
      ? 'https://erpapi.parthoffset.shridaay.com'
      : 'https://erpuatapi.parthoffset.shridaay.com';
  }

  _getPublicApiBaseUrl(context = {}) {
    const explicitCandidates = [
      process.env.PUBLIC_API_BASE_URL,
      process.env.API_PUBLIC_URL,
      process.env.BACKEND_PUBLIC_URL,
    ].map((value) => this._normalizeBaseUrl(value)).filter(Boolean);

    // 1. Allow explicitly defined API URLs first
    if (explicitCandidates.length > 0) return explicitCandidates[0];

    // 2. Use the exact host that made the request, whether it is localhost or live
    const requestProto = context.forwardedProto || context.protocol || 'https';
    const requestHost = context.forwardedHost || context.host;
    const requestBase = requestHost ? this._normalizeBaseUrl(`${requestProto}://${requestHost}`) : '';
    if (requestBase) return requestBase;

    // 3. Derive from origin
    const originApiBase = this._deriveApiBaseFromOrigin(context.publicOrigin);
    if (originApiBase) return originApiBase;

    // 4. Use local env variables
    const localEnvCandidates = [
      process.env.VITE_SERVER_URL,
      process.env.VITE_PHOTO_URL,
      process.env.FRONTEND_URL,
      process.env.frontend_url,
    ].map((value) => this._normalizeBaseUrl(value)).filter(Boolean);
    if (localEnvCandidates.length > 0) return localEnvCandidates[0];

    // 5. Fallback to default UAT/Prod
    return this._defaultPublicApiBaseUrl();
  }

  _buildPublicAssetUrl(pathOrUrl, context = {}) {
    if (!pathOrUrl) return '';
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    return `${this._getPublicApiBaseUrl(context)}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
  }

  /**
   * Helper to check if a job is repeat or new
   */
  async checkIsRepeat(data, existingDoc = null) {
    const artWorkVal = String(data?.artWork || existingDoc?.artWork || '').toLowerCase();
    if (artWorkVal === 'repeat') return true;

    const orderModeVal = String(data?.orderMode || existingDoc?.orderMode || '').toLowerCase();
    if (orderModeVal === 'repeat' || orderModeVal.includes('repeat')) return true;

    if (data?.orderMode && typeof data.orderMode === 'object') {
      const modeName = String(data.orderMode.name || data.orderMode.mode || '').toLowerCase();
      if (modeName.includes('repeat')) return true;
    }
    if (existingDoc?.orderMode && typeof existingDoc.orderMode === 'object') {
      const modeName = String(existingDoc.orderMode.name || existingDoc.orderMode.mode || '').toLowerCase();
      if (modeName.includes('repeat')) return true;
    }

    const orderModeId = (typeof data?.orderMode === 'string' && /^[0-9a-fA-F]{24}$/.test(data.orderMode))
      ? data.orderMode
      : ((typeof existingDoc?.orderMode === 'string' && /^[0-9a-fA-F]{24}$/.test(existingDoc.orderMode)) ? existingDoc.orderMode : null);

    if (orderModeId) {
      try {
        const OrderMode = mongoose.models.OrderMode || require('../../master/models').OrderMode;
        const omDoc = await OrderMode.findById(orderModeId);
        if (omDoc && String(omDoc.name || '').toLowerCase().includes('repeat')) {
          return true;
        }
      } catch (e) {}
    }

    return false;
  }

  /**
   * Validate artWorkNumber is unique across Artwork and SOB modules
   * @param {string} artWorkNumber - Art Work Number to validate
   * @param {string} excludeArtworkId - Artwork ID to exclude (for updates)
   * @param {string} excludeSobId - SOB ID to exclude (for updates)
   * @param {boolean} isRepeat - Whether this is a repeat job
   * @returns {Promise<void>}
   */
  async validateArtWorkNumber(artWorkNumber, excludeArtworkId = null, excludeSobId = null, isRepeat = false) {
    if (!artWorkNumber || String(artWorkNumber).trim() === '' || isRepeat) {
      return;
    }

    const cleanNum = String(artWorkNumber).trim();
    const escapedNum = cleanNum.replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');

    let currentArtwork = null;
    if (excludeArtworkId) {
      currentArtwork = await ArtWork.findById(excludeArtworkId).populate('orderMode');
      if (currentArtwork) {
        if (currentArtwork.artWorkNumber && currentArtwork.artWorkNumber.trim().toLowerCase() === cleanNum.toLowerCase()) {
          return;
        }
        const isAlreadyRepeat = await this.checkIsRepeat(currentArtwork);
        if (isAlreadyRepeat) {
          return;
        }
      }
    }

    let currentSob = null;
    if (excludeSobId) {
      currentSob = await SalesOrderBooking.findById(excludeSobId).populate('orderMode');
      if (currentSob) {
        if (currentSob.artWorkNumber && currentSob.artWorkNumber.trim().toLowerCase() === cleanNum.toLowerCase()) {
          return;
        }
        const isAlreadyRepeat = await this.checkIsRepeat(currentSob);
        if (isAlreadyRepeat) {
          return;
        }
      }
    }

    // 1. Check existing Artwork records
    const artworkQuery = {
      artWorkNumber: { $regex: new RegExp(`^${escapedNum}$`, 'i') },
      status: { $ne: STATUS.DELETED },
    };
    if (excludeArtworkId) {
      artworkQuery._id = { $ne: excludeArtworkId };
    }
    const existingArtwork = await ArtWork.findOne(artworkQuery);
    if (existingArtwork) {
      if (currentArtwork && currentArtwork.product && existingArtwork.product && currentArtwork.product.toString() === existingArtwork.product.toString()) {
        return;
      }
      const existingIsRepeat = await this.checkIsRepeat(existingArtwork);
      if (existingIsRepeat) {
        return;
      }
      throw ApiError.badRequest(`This Artwork Number already exists.`);
    }

    // 2. Check existing SOB records
    const sobQuery = {
      artWorkNumber: { $regex: new RegExp(`^${escapedNum}$`, 'i') },
      status: { $ne: STATUS.DELETED },
    };
    if (excludeSobId) {
      sobQuery._id = { $ne: excludeSobId };
    } else if (excludeArtworkId && currentArtwork?.salesOrderBookingId) {
      sobQuery._id = { $ne: currentArtwork.salesOrderBookingId };
    }
    const existingSob = await SalesOrderBooking.findOne(sobQuery);
    if (existingSob) {
      if (currentArtwork && currentArtwork.product && existingSob.product && currentArtwork.product.toString() === existingSob.product.toString()) {
        return;
      }
      const existingIsRepeat = await this.checkIsRepeat(existingSob);
      if (existingIsRepeat) {
        return;
      }
      throw ApiError.badRequest(`This Artwork Number already exists.`);
    }
  }

  async checkArtWorkNumberExists(artWorkNumber, excludeArtworkId = null, isRepeat = false) {
    if (!artWorkNumber || !String(artWorkNumber).trim() || isRepeat) {
      return false;
    }
    try {
      await this.validateArtWorkNumber(artWorkNumber, excludeArtworkId, null, isRepeat);
      return false;
    } catch (err) {
      return true;
    }
  }

  /**
   * Create ArtWork
   * @param {Object} data - ArtWork data
   * @param {string} userId - Creating user's ID
   * @returns {Promise<Object>}
   */
  async create(data, userId = null) {
    const nvz = Array.isArray(data?.nvz) ? data.nvz : [];
    const nvzIncludesOther = nvz.includes('Other');
    const otherNvz = nvzIncludesOther ? String(data?.otherNvz ?? '').trim() : '';

    if (data.artWorkNumber && String(data.artWorkNumber).trim() !== '') {
      data.artWorkNumber = String(data.artWorkNumber).trim();
      const isRepeat = await this.checkIsRepeat(data);
      await this.validateArtWorkNumber(data.artWorkNumber, null, null, isRepeat);
    }

    const artWorkData = {
      ...data,
      nvz,
      otherNvz,
      status: STATUS.ACTIVE,
      createdBy: userId,
      updatedBy: userId,
    };

    // Set default status if not provided
    if (!artWorkData.artWorkStatus) {
      artWorkData.artWorkStatus = 'pending';
    }

    // ADDED: Audit logging is handled automatically via mongoose auditPlugin on the ArtWork schema.
    const artWork = await ArtWork.create(artWorkData);

    if (artWork.product) {
      const candidate = artWork.artWorkNumber || artWork.artWorkNo;
      if (candidate && typeof candidate === 'string') {
        const trimmed = candidate.trim();
        const lower = trimmed.toLowerCase();
        if (trimmed && trimmed !== '-' && lower !== 'new' && lower !== 'repeat' && lower !== 'n/a' && lower !== 'text') {
          try {
            const Product = require('../../master/models').Product;
            await Product.updateOne({ _id: artWork.product }, { $set: { artWork: trimmed } }, { timestamps: false });
          } catch (syncErr) {
            logger.error('Error syncing artwork to product on create:', syncErr);
          }
        }
      }
    }

    logger.info('ArtWork created', {
      id: artWork._id,
      artWorkNo: artWork.artWorkNo,
      userId,
    });

    return artWork;
  }

  async getById(id, options = {}) {
    const artWork = await super.getById(id, options);
    if (artWork) {
      if (artWork.status === 2 || artWork.status === 3) {
        return artWork;
      }
      let modified = false;
      const updateFields = {};
      if ((artWork.isApprovalCancelled || artWork.sendForApproval?.status === 'yes') && artWork.correctionInformation?.markAsFinalRevision) {
        artWork.correctionInformation.markAsFinalRevision = false;
        updateFields['correctionInformation.markAsFinalRevision'] = false;
        modified = true;
      }
      if (artWork.versions && artWork.versions.length > 0) {
        artWork.versions.forEach((v) => {
          // If a version has sentAt newer than decisionAt (which means a decision from the past was falsely applied to a newly sent version)
          if (v.sentAt && v.decisionAt && new Date(v.sentAt).getTime() > new Date(v.decisionAt).getTime()) {
            v.clientDecision = 'Pending';
            v.decisionAt = null;
            v.clientName = null;
            v.clientFeedback = null;
            modified = true;
          }
        });
        if (modified) {
          artWork.isApprovalCancelled = false;
          updateFields.isApprovalCancelled = false;
          updateFields.versions = artWork.versions;
        }
      }

      const prevStatus = artWork.artWorkStatus;
      syncArtWorkStatus(artWork);
      if (artWork.artWorkStatus !== prevStatus) {
        updateFields.artWorkStatus = artWork.artWorkStatus;
        modified = true;
      }

      if (modified) {
        await ArtWork.findByIdAndUpdate(id, { $set: updateFields });
      }
    }
    return artWork;
  }

  /**
   * Update ArtWork
   * @param {string} id - ArtWork ID
   * @param {Object} data - Update data
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Object>}
   */
  _resolveNotificationRecipientUserId(artWork = {}, versionEntry = null) {
    const candidates = [
      versionEntry?.designerName,
      artWork?.sendForApproval?.designerName,
      artWork?.correctionInformation?.receivedDesinerName,
      artWork?.correctionInformation?.information?.[artWork.currentVersion - 1]?.designerName,
    ];

    for (const candidate of candidates) {
      if (!candidate) continue;

      // If candidate is an ObjectId instance
      if (candidate._bsontype === 'ObjectId' || (typeof candidate === 'object' && candidate.toString && /^[0-9a-fA-F]{24}$/.test(candidate.toString()))) {
        return candidate.toString();
      }

      if (typeof candidate === 'string') {
        if (/^[0-9a-fA-F]{24}$/.test(candidate)) {
          return candidate;
        }
        continue;
      }

      if (candidate._id) {
        const idValue = candidate._id.toString();
        if (/^[0-9a-fA-F]{24}$/.test(idValue)) {
          return idValue;
        }
      }

      const candidateValue = candidate.toString();
      if (/^[0-9a-fA-F]{24}$/.test(candidateValue)) {
        return candidateValue;
      }
    }

    return null;
  }

  async update(id, data, userId = null) {
    const existingArtWork = await ArtWork.findById(id).populate('salesOrderBookingId');
    if (!existingArtWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    // Validate uniqueness of artWorkNumber globally across Artwork and SOB modules only if artWorkNumber actually changed
    if (data.artWorkNumber !== undefined && data.artWorkNumber !== null) {
      const newNum = String(data.artWorkNumber).trim();
      const oldNum = String(existingArtWork.artWorkNumber || '').trim();
      if (newNum !== '' && newNum.toUpperCase() !== oldNum.toUpperCase()) {
        data.artWorkNumber = newNum;
        const isRepeat = await this.checkIsRepeat(data, existingArtWork);
        await this.validateArtWorkNumber(data.artWorkNumber, id, null, isRepeat);
      }
    }

    // Update the ArtWork
    const updateData = {
      ...data,
      updatedBy: userId,
    };

    // Keep otherNvz consistent with nvz selection when nvz is provided in payload
    if (Object.prototype.hasOwnProperty.call(updateData, 'nvz')) {
      const nvz = Array.isArray(updateData.nvz) ? updateData.nvz : [];
      const nvzIncludesOther = nvz.includes('Other');
      updateData.nvz = nvz;
      updateData.otherNvz = nvzIncludesOther
        ? String(updateData.otherNvz ?? existingArtWork.otherNvz ?? '').trim()
        : '';
    }

    delete updateData._id;
    delete updateData.createdAt;
    delete updateData.createdBy;
    delete updateData.artWorkNo; // Never update artWorkNo
    delete updateData.sobNo; // Never update sobNo

    // Never update salesOrderBookingId if empty string or object
    if (!updateData.salesOrderBookingId || updateData.salesOrderBookingId === '' || typeof updateData.salesOrderBookingId === 'object') {
      delete updateData.salesOrderBookingId;
    }

    // GUARD: Protect sendForApproval.status from accidental reset when in active approval.
    // If the artwork was already sent to client (status = 'yes') and is NOT in pending,
    // a normal Save should NEVER revert it back to 'no'.
    if (
      existingArtWork.artWorkStatus !== 'pending' &&
      !existingArtWork.isApprovalCancelled &&
      existingArtWork.sendForApproval?.status === 'yes' &&
      updateData.sendForApproval?.status !== 'yes'
    ) {
      updateData.sendForApproval = {
        ...updateData.sendForApproval,
        status: 'yes',
        dateAndTime: updateData.sendForApproval?.dateAndTime || existingArtWork.sendForApproval?.dateAndTime || existingArtWork.sendForApproval?.date,
        date: updateData.sendForApproval?.date || existingArtWork.sendForApproval?.date || existingArtWork.sendForApproval?.dateAndTime,
      };
    }

    // GUARD: Protect client decisions, reminders, and reminderLogs from being overwritten by stale admin form saves.
    if (existingArtWork.versions && Array.isArray(existingArtWork.versions)) {
      const payloadVersions = Array.isArray(updateData.versions) ? updateData.versions : [];
      updateData.versions = existingArtWork.versions.map((existingVer) => {
        const payloadVer = payloadVersions.find(v => (v._id && existingVer._id) ? String(v._id) === String(existingVer._id) : v.versionNumber === existingVer.versionNumber);
        if (!payloadVer) return existingVer;

        const hasDbDecision = existingVer.clientDecision && !['Pending', 'pending', ''].includes(existingVer.clientDecision);
        return {
          ...payloadVer,
          clientDecision: hasDbDecision ? existingVer.clientDecision : (payloadVer.clientDecision || existingVer.clientDecision),
          decisionAt: existingVer.decisionAt || payloadVer.decisionAt,
          clientName: existingVer.clientName || payloadVer.clientName,
          clientNotes: existingVer.clientNotes || payloadVer.clientNotes,
          clientAnnotations: existingVer.clientAnnotations || payloadVer.clientAnnotations,
          clientAttachments: existingVer.clientAttachments || payloadVer.clientAttachments,
          approvalTokens: existingVer.approvalTokens || payloadVer.approvalTokens,
          approvalToken: existingVer.approvalToken || payloadVer.approvalToken,
        };
      });
    }

    if (existingArtWork.reminders && existingArtWork.reminders.length > 0) {
      updateData.reminders = existingArtWork.reminders;
    }
    if (existingArtWork.reminderLogs && existingArtWork.reminderLogs.length > 0) {
      updateData.reminderLogs = existingArtWork.reminderLogs;
    }

    const isSendForApprovalYes = (updateData.sendForApproval?.status || existingArtWork.sendForApproval?.status) === 'yes';
    if (isSendForApprovalYes) {
      if (updateData.correctionInformation) {
        updateData.correctionInformation.markAsFinalRevision = false;
      }
      updateData.markAsFinalRevision = false;
    }

    const isMarkFinal = !isSendForApprovalYes && (updateData.correctionInformation?.markAsFinalRevision === true || updateData.markAsFinalRevision === true);
    if (isMarkFinal) {
      updateData.isApprovalCancelled = false;
      updateData.artWorkStatus = 'approved';
    }

    const docToSync = {
      versions: updateData.versions || existingArtWork.versions || [],
      currentVersion: updateData.currentVersion || existingArtWork.currentVersion || 1,
      artWorkStatus: updateData.artWorkStatus || existingArtWork.artWorkStatus,
      isApprovalCancelled: updateData.isApprovalCancelled !== undefined ? updateData.isApprovalCancelled : existingArtWork.isApprovalCancelled,
      cancellationLogs: existingArtWork.cancellationLogs || [],
      sendForApproval: updateData.sendForApproval || existingArtWork.sendForApproval,
      correctionInformation: updateData.correctionInformation || existingArtWork.correctionInformation,
      markAsFinalRevision: isSendForApprovalYes ? false : (updateData.markAsFinalRevision !== undefined ? updateData.markAsFinalRevision : existingArtWork.markAsFinalRevision),
    };
    if (isSendForApprovalYes && existingArtWork.sendForApproval?.status === 'no' && docToSync.artWorkStatus === 'approved') {
      docToSync.artWorkStatus = 'pending';
    }
    syncArtWorkStatus(docToSync);
    updateData.artWorkStatus = docToSync.artWorkStatus;

    // ADDED: Audit logging of update is handled automatically via mongoose auditPlugin on the ArtWork schema.
    const updatedArtWork = await ArtWork.findByIdAndUpdate(
      id,
      updateData,
      { new: true, runValidators: true }
    );

    // Sync the updated artwork number to existing Job Sheets and Job Cards
    if (existingArtWork.artWorkNumber !== updatedArtWork.artWorkNumber) {
      await this._syncRelatedRecords(updatedArtWork, existingArtWork.artWorkNumber);
    }

    if (updatedArtWork && updatedArtWork.product) {
      const candidate = updatedArtWork.artWorkNumber || updatedArtWork.artWorkNo;
      if (candidate && typeof candidate === 'string') {
        const trimmed = candidate.trim();
        const lower = trimmed.toLowerCase();
        if (trimmed && trimmed !== '-' && lower !== 'new' && lower !== 'repeat' && lower !== 'n/a' && lower !== 'text') {
          try {
            const Product = require('../../master/models').Product;
            await Product.updateOne({ _id: updatedArtWork.product }, { $set: { artWork: trimmed } }, { timestamps: false });
          } catch (syncErr) {
            logger.error('Error syncing artwork to product on update:', syncErr);
          }
        }
      }
    }

    logger.info('ArtWork updated', {
      id: updatedArtWork._id,
      artWorkNo: updatedArtWork.artWorkNo,
      userId,
    });

    return updatedArtWork;
  }

  async deleteVersion(id, userId) {
    const artWork = await ArtWork.findById(id);
    if (!artWork) throw new Error('ArtWork not found');
    if (!artWork.versions || artWork.versions.length === 0) throw new Error('No versions found to delete');
    const removedVersion = artWork.versions.pop();
    artWork.artWorkStatus = 'pending';
    artWork.currentVersion = removedVersion.versionNumber;
    artWork.updatedBy = userId;
    if (artWork.versions.length > 0) {
      const prevVersion = artWork.versions[artWork.versions.length - 1];
      if (artWork.sendForApproval) artWork.sendForApproval.googleDriveLinks = prevVersion.googleDriveLinks || [];
    } else if (artWork.sendForApproval) {
      artWork.sendForApproval.googleDriveLinks = [];
      artWork.sendForApproval.googleDriveLink = "";
    }
    syncArtWorkStatus(artWork);
    await artWork.save();
    return artWork;
  }

  /**
   * Revert an approved ArtWork back to "approval_pending" status.
   * Admin / Super Admin only.
   * Preserves all versions, decisions, notes, annotations, drive links, images, and reminders 100% intact.
   * @param {string} id - ArtWork ID
   * @param {string} userId - ID of the user performing the action
   * @returns {Promise<Object>} Updated ArtWork
   */
  async revertApproval(id, userId = null) {
    const artWork = await ArtWork.findById(id);
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    if (artWork.artWorkStatus !== 'approved' && !artWork.isApprovalCancelled) {
      throw ApiError.badRequest('Only approved artworks can be reverted to Approval Pending');
    }

    // Set approval cancelled flag and status
    artWork.isApprovalCancelled = true;
    artWork.artWorkStatus = 'approval_pending';
    if (userId) {
      artWork.updatedBy = userId;
    }

    if (artWork.correctionInformation) {
      artWork.correctionInformation.markAsFinalRevision = false;
      artWork.markModified('correctionInformation');
    }

    // Reset active reminders for the new cycle (starts from Reminder 1)
    artWork.reminders = [1, 2, 3, 4, 5].map(n => ({
      reminderNumber: n,
      versionNumber: artWork.currentVersion || 1,
      status: 'Pending',
      sentAt: null,
      sentBy: null,
      recipients: []
    }));
    artWork.markModified('reminders');

    // DO NOT wipe out or remove any version decision!
    // Keep 'Approved' decision and notes so Version History row remains 100% visible.
    // Restore any version where decision was previously set to 'Pending' in test
    if (artWork.versions && artWork.versions.length > 0) {
      artWork.versions.forEach((v) => {
        if (v.decisionAt && (v.clientDecision === 'Pending' || !v.clientDecision)) {
          v.clientDecision = 'Approved';
        }
      });
      artWork.markModified('versions');
    }

    syncArtWorkStatus(artWork);
    artWork.artWorkStatus = 'approval_pending';

    await artWork.save();

    return ArtWork.findById(id).populate(this.defaultPopulate);
  }

  /**
   * Soft delete ArtWork with cascading cleanup
   * - Reverts SalesOrderBooking status to "pending"
   * - Soft-deletes associated Foils and Emboss records
   * - Removes from Job Sheets (cascading cleanup)
   * @param {string} id - ArtWork ID
   * @param {string} userId - Deleting user's ID
   * @param {string} reason - Deletion reason
   * @returns {Promise<Object>}
   */
  async delete(id, userId = null, reason = 'No reason provided') {
    const artWork = await ArtWork.findOne({ _id: id, status: { $ne: STATUS.DELETED } });
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    const artWorkId = artWork._id;
    const artWorkNo = artWork.artWorkNo;
    const productId = artWork.product?.toString();
    const salesOrderBookingId = artWork.salesOrderBookingId;

    // Refuse when material has already moved for a Job Card made from this ArtWork
    await this._assertNoMaterialActivity(artWorkId, artWorkNo);

    const deletedArtWork = await withTransaction(async (session) => {
      // 1. Soft delete the ArtWork (once)
      const query = ArtWork.findOneAndUpdate(
        { _id: id, status: { $ne: STATUS.DELETED } },
        { status: STATUS.DELETED, updatedBy: userId },
        { new: true, session, context: { reason, userId } }
      );
      query._context = { reason, userId };
      const deleted = await query;
      if (!deleted) throw ApiError.notFound('ArtWork not found');

      // 2. Revert SalesOrderBooking status to "pending" but do not clear artWorkNumber
      if (salesOrderBookingId) {
        await SalesOrderBooking.updateOne(
          { _id: salesOrderBookingId },
          { $set: { salesOrderBookingStatus: 'pending' } },
          { session, skipAudit: true }
        );
      }

      // 3. Soft-delete associated Foils and Emboss records
      await this._softDeleteFoilsAndEmboss(artWorkId, session);

      // 4. Cleanup Job Sheets (and their Job Cards / plates)
      await this._cleanupJobSheets(artWorkId, artWorkNo, productId, session);

      return deleted;
    });

    if (salesOrderBookingId) {
      logger.info('SalesOrderBooking status reverted to pending', {
        salesOrderBookingId,
        reason: 'ArtWork deleted',
      });
    }

    logger.info('ArtWork deleted with cascading cleanup', {
      id: deletedArtWork._id,
      artWorkNo: deletedArtWork.artWorkNo,
      salesOrderBookingId,
      userId,
      reason,
    });

    return deletedArtWork;
  }

  /**
   * Refuse to delete an ArtWork whose Job Cards already have a Material Requisition, Material Issue
   * or Job Work Challan (stock / purchasing already started for them).
   * @private
   */
  async _assertNoMaterialActivity(artWorkId, artWorkNo) {
    const sheetIds = await JobSheetPreparation.find({ artWork: artWorkId, status: { $ne: STATUS.DELETED } }).distinct('_id');
    if (!sheetIds.length) return;
    const jobCards = await JobCardGenerate.find({ jobCardNo: { $in: sheetIds }, status: { $ne: STATUS.DELETED } }).select('_id').lean();
    if (!jobCards.length) return;
    const jobCardIds = jobCards.map((jc) => jc._id);

    const [mrs, issues, challans] = await Promise.all([
      MaterialRequisition.find({ jobCard: { $in: jobCardIds }, status: { $ne: STATUS.DELETED }, mrStatus: { $nin: ['cancelled', 'rejected'] } })
        .select('requisitionNo').limit(3).lean(),
      MaterialIssue.find({ jobCard: { $in: jobCardIds }, status: { $ne: STATUS.DELETED }, issueStatus: { $ne: 'cancelled' } })
        .select('issueNumber issueNo').limit(3).lean(),
      JobWorkChallan.find({ jobCard: { $in: jobCardIds }, status: { $ne: STATUS.DELETED }, challanStatus: { $ne: 'cancelled' } })
        .select('challanNumber challanNo').limit(3).lean(),
    ]);
    const refs = [
      ...mrs.map((d) => d.requisitionNo),
      ...issues.map((d) => d.issueNumber || d.issueNo),
      ...challans.map((d) => d.challanNumber || d.challanNo),
    ].filter(Boolean);
    if (mrs.length || issues.length || challans.length) {
      throw ApiError.badRequest(
        `ArtWork ${artWorkNo} cannot be deleted: its Job Card already has material documents${refs.length ? ` (${refs.join(', ')})` : ''}. Cancel them first.`
      );
    }
  }

  /**
   * Soft-delete associated Foils and Emboss records
   * @private
   */
  async _softDeleteFoilsAndEmboss(artWorkId, session = null) {
    const foilsResult = await Foils.updateMany(
      { artWorkId },
      { status: STATUS.DELETED },
      { skipAudit: true, session }
    );

    const embossResult = await Emboss.updateMany(
      { artWorkId },
      { status: STATUS.DELETED },
      { skipAudit: true, session }
    );

    logger.debug('Soft-deleted Foils and Emboss records', {
      artWorkId,
      foilsDeleted: foilsResult.modifiedCount,
      embossDeleted: embossResult.modifiedCount,
    });
  }

  /**
   * Cleanup Job Sheets - remove artwork from them and cascade if needed
   * @private
   */
  async _cleanupJobSheets(artWorkId, artWorkNo, productId, session = null) {
    // Find all active Job Sheets containing this artwork
    const jobSheets = await JobSheetPreparation.find({
      artWork: artWorkId,
      status: { $ne: STATUS.DELETED },
    }).session(session);

    logger.debug('Found Job Sheets to cleanup', {
      artWorkId,
      count: jobSheets.length,
    });

    for (const js of jobSheets) {
      // Remove from artWork ID array
      const originalCount = js.artWork?.length || 0;
      js.artWork = (js.artWork || []).filter(
        (id) => id.toString() !== artWorkId.toString()
      );
      const newCount = js.artWork.length;

      // Remove from artWorkDetails flat array
      if (js.artWorkDetails && js.artWorkDetails.length > 0) {
        js.artWorkDetails = js.artWorkDetails.filter((detail) => {
          const sameNo = detail.artWorkNo === artWorkNo;
          const sameProd = detail.productId?.toString() === productId;
          return !(sameNo && sameProd);
        });
      }

      // Case A: Job Sheet becomes empty after removal
      if (js.artWork.length === 0) {
        js.status = STATUS.DELETED;

        logger.info('Job Sheet soft-deleted (no artworks left)', {
          jobSheetId: js._id,
          jobCardNo: js.jobCardNo,
        });

        // Cascade delete to linked process records
        await this._cascadeDeleteJobSheetRecords(js._id, session);
      } else {
        // Case B: Job Sheet still has other artworks - cleanup Job Cards
        logger.debug('ArtWork removed from Job Sheet', {
          jobSheetId: js._id,
          originalCount,
          newCount,
        });

        await this._cleanupJobCards(js._id, artWorkNo, productId, session);
      }

      // Bypass audit logs since this is a system-level cascade update/delete
      js.skipAudit = true;
      await js.save({ session });
    }
  }

  /**
   * Cascade delete Job Sheet related records
   * @private
   */
  async _cascadeDeleteJobSheetRecords(jobSheetId, session = null) {
    const filter = { jobCardNo: jobSheetId };

    // Sequential: operations in one transaction must not run in parallel (system-level cascade: no audit rows)
    const jobCards = await JobCardGenerate.updateMany(filter, { status: STATUS.DELETED }, { skipAudit: true, session });
    const dieDrawings = await DieDrawing.updateMany(filter, { status: STATUS.DELETED }, { skipAudit: true, session });
    const printingPlates = await PrintingPlate.updateMany(filter, { status: STATUS.DELETED }, { skipAudit: true, session });
    const coatingPlates = await CoatingPlate.updateMany(filter, { status: STATUS.DELETED }, { skipAudit: true, session });

    logger.debug('Cascade deleted Job Sheet related records', {
      jobSheetId,
      jobCardsDeleted: jobCards.modifiedCount,
      dieDrawingsDeleted: dieDrawings.modifiedCount,
      printingPlatesDeleted: printingPlates.modifiedCount,
      coatingPlatesDeleted: coatingPlates.modifiedCount,
    });
  }

  /**
   * Cleanup Job Cards' artWorkDetails
   * @private
   */
  async _cleanupJobCards(jobSheetId, artWorkNo, productId, session = null) {
    const linkedJobCards = await JobCardGenerate.find({
      jobCardNo: jobSheetId,
      status: { $ne: STATUS.DELETED },
    }).session(session);

    for (const jc of linkedJobCards) {
      if (jc.artWorkDetails && jc.artWorkDetails.length > 0) {
        jc.artWorkDetails = jc.artWorkDetails.filter((detail) => {
          const sameNo = detail.artWorkNo === artWorkNo;
          const sameProd = detail.productId?.toString() === productId;
          return !(sameNo && sameProd);
        });

        // Bypass audit logs since this is a system-level cascade update
        jc.skipAudit = true;
        await jc.save({ session });
      }
    }
  }

  /**
   * Find ArtWork by SOB ID
   * @param {string} sobId - SalesOrderBooking ObjectId
   * @returns {Promise<Object>}
   */
  async findBySalesOrderBookingId(sobId) {
    return ArtWork.findOne({
      salesOrderBookingId: sobId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find ArtWorks by client
   * @param {string} clientId - Client ObjectId
   * @returns {Promise<Array>}
   */
  async findByClient(clientId) {
    return ArtWork.find({
      client: clientId,
      status: { $ne: STATUS.DELETED },
    }).populate(this.options.defaultPopulate);
  }

  /**
   * Find ArtWorks by status
   * @param {string} artWorkStatus - ArtWork status
   * @returns {Promise<Array>}
   */
  async findByStatus(artWorkStatus, query = {}) {
    const filter = {
      artWorkStatus,
      status: { $ne: STATUS.DELETED },
    };
    if (query.unreadOnly === 'true') {
      filter.notificationStatus = { $ne: 'Read' };
    }
    return ArtWork.find(filter).populate(this.options.defaultPopulate);
  }

  /**
   * Get pending ArtWorks count
   * @returns {Promise<number>}
   */
  async getPendingCount() {
    return ArtWork.countDocuments({
      artWorkStatus: 'pending',
      status: { $ne: STATUS.DELETED },
    });
  }

  /**
   * Get ArtWork with full workflow details
   * @param {string} id - ArtWork ID
   * @returns {Promise<Object>}
   */
  async getWithWorkflowDetails(id) {
    const artWork = await ArtWork.findById(id)
      .populate(this.options.defaultPopulate);

    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    // Get related records
    const [foils, emboss, jobSheets] = await Promise.all([
      Foils.find({ artWorkId: id, status: { $ne: STATUS.DELETED } }),
      Emboss.find({ artWorkId: id, status: { $ne: STATUS.DELETED } }),
      JobSheetPreparation.find({ artWork: id, status: { $ne: STATUS.DELETED } }),
    ]);

    return {
      artWork,
      foils,
      emboss,
      jobSheets,
    };
  }

  /**
   * Submit client feedback for an artwork version
   * @param {string} id - ArtWork ID
   * @param {Object} feedback - { decision, notes, annotations }
   * @returns {Promise<Object>} Updated ArtWork
   */
  async submitClientFeedback(id, feedback) {
    const {
      decision,
      notes,
      annotations,
      annotatedImages,
      clientAttachments,
      clientSignature,
      clientName,
      exactActionTime,
      token,
      version,
      publicOrigin,
      forwardedHost,
      forwardedProto,
      host,
      protocol,
    } = feedback;

    if (Array.isArray(clientAttachments) && clientAttachments.length > 1) {
      throw ApiError.badRequest('Only one artwork image can be uploaded.');
    }

    const requestedVersion = Number(version);
    const publicUrlContext = {
      publicOrigin,
      forwardedHost,
      forwardedProto,
      host,
      protocol,
    };
    const fs = require('fs');
    const path = require('path');

    const artWork = await ArtWork.findById(id);
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    // Initialize versions array if it doesn't exist
    if (!artWork.versions) {
      artWork.versions = [];
    }

    let versionEntry = null;
    if (token) {
      versionEntry = artWork.versions.find(v => {
        if (v.approvalToken === token) return true;
        if (v.approvalTokens && Array.isArray(v.approvalTokens)) {
          return v.approvalTokens.some(t => t.token === token);
        }
        return false;
      });
    }
    if (!versionEntry && requestedVersion) {
      versionEntry = artWork.versions.slice().reverse().find(v => v.versionNumber === requestedVersion);
    }
    if (!versionEntry) {
      versionEntry = artWork.versions.slice().reverse().find(v => v.versionNumber === artWork.currentVersion);
    }

    if (!versionEntry) {
      // Create version entry if it doesn't exist (e.g. legacy data)
      versionEntry = {
        versionNumber: artWork.currentVersion || 1,
        artworkImage: artWork.artworkImage,
        googleDriveLink: artWork.sendForApproval?.googleDriveLink,
        googleDriveLinks: artWork.sendForApproval?.googleDriveLinks || [], // FIX: Added multiple links
        designerName: artWork.sendForApproval?.designerName,
        sentAt: artWork.sendForApproval?.date || new Date(),
        clientDecision: 'Pending',
        approvalToken: token || undefined,
      };
      artWork.versions.push(versionEntry);
      // Re-find to get the reference
      versionEntry = artWork.versions[artWork.versions.length - 1];
    }

    // Strict Guard: Ensure submission is only allowed on the latest active entry of currentVersion
    const sameVersionEntries = (artWork.versions || []).filter(v => v.versionNumber === artWork.currentVersion);
    const latestEntryForCurrentVersion = sameVersionEntries[sameVersionEntries.length - 1];
    const isLatestActiveEntry = versionEntry && latestEntryForCurrentVersion && (
      (versionEntry._id && latestEntryForCurrentVersion._id)
        ? (versionEntry._id.toString() === latestEntryForCurrentVersion._id.toString())
        : (versionEntry === latestEntryForCurrentVersion)
    );
    if (!isLatestActiveEntry || versionEntry.versionNumber !== artWork.currentVersion) {
      throw ApiError.forbidden('This link is no longer active because a newer link has been sent for this artwork.');
    }

    // Update feedback immediately (First save to block race condition)
    const targetVerIndex = artWork.versions.findIndex(v => (v._id && versionEntry._id) ? String(v._id) === String(versionEntry._id) : v === versionEntry);
    const normalizedDecision = (decision === 'Approve' || decision === 'Approved') ? 'Approved' : decision; // CHANGED
    if (targetVerIndex !== -1) {
      artWork.versions[targetVerIndex].clientDecision = normalizedDecision; // CHANGED
      artWork.versions[targetVerIndex].clientNotes = notes;
      artWork.versions[targetVerIndex].clientAnnotations = annotations;
      artWork.versions[targetVerIndex].clientAttachments = clientAttachments || [];
      artWork.versions[targetVerIndex].clientName = clientName || '';
      artWork.versions[targetVerIndex].decisionAt = exactActionTime ? new Date(exactActionTime) : new Date();
    }
    artWork.markModified('versions');

    // Reset approval cancelled flag since client has now given feedback
    artWork.isApprovalCancelled = false;
    artWork.markModified('isApprovalCancelled');

    // Update main artwork status and handle version increment
    const recipientUserId = this._resolveNotificationRecipientUserId(artWork, versionEntry);

    if (normalizedDecision === 'Approved') { // CHANGED
      artWork.artWorkStatus = 'approved';
      artWork.notificationStatus = 'Unread';
      await notificationService.createNotification({
        artWorkId: id,
        type: 'Approved',
        message: 'Artwork has been approved by the client.',
        createdBy: clientName || artWork.client?.clientName || 'Client',
        recipientUserId: recipientUserId,
      });
    } else if (decision === 'Need Correction' || decision === 'Reject') {
      artWork.artWorkStatus = decision === 'Reject' ? 'rejected' : 'correction_required';
      artWork.notificationStatus = 'Unread';
      await notificationService.createNotification({
        artWorkId: id,
        type: decision === 'Reject' ? 'Rejected' : 'Correction Required',
        message: decision === 'Reject' ? 'Artwork has been rejected by client.' : 'Artwork requires correction.',
        createdBy: clientName || artWork.client?.clientName || 'Client',
        recipientUserId: recipientUserId,
      });

      // Clear the Drive links in the admin "sendForApproval" object so the text box is empty for the next version
      if (artWork.sendForApproval) {
        artWork.sendForApproval.googleDriveLink = "";
        artWork.sendForApproval.googleDriveLinks = [];
      }
    }

    syncArtWorkStatus(artWork);
   
    // Save state immediately to block concurrent access/submissions
    await artWork.save();

    const feedbackDir = path.join(__dirname, '../../../uploads/production/artwork-feedback');
    if (!fs.existsSync(feedbackDir)) {
      fs.mkdirSync(feedbackDir, { recursive: true });
    }

    let annotationDriveLinks = [];
    let annotationPublicLinks = [];

    // Save processed images (base64) to files
    if (annotatedImages && Array.isArray(annotatedImages)) {
      const savedPaths = [];
      const driveFolder = artWork.sendForApproval?.googleDriveLink || versionEntry.googleDriveLink;

      for (let i = 0; i < annotatedImages.length; i++) {
        if (!annotatedImages[i]) continue;
        const base64Data = annotatedImages[i].replace(/^data:image\/\w+;base64,/, "");

        // Exact filename syntax requested by user
        const suffix = annotatedImages.length > 1 ? `-${i + 1}` : "";
        const filename = `ArtworkNO-${artWork.artWorkNumber || artWork._id}_V${artWork.currentVersion}${suffix}_changed.jpg`;
        const filePath = path.join(feedbackDir, filename);

        fs.writeFileSync(filePath, base64Data, 'base64');
        logger.info('Artwork feedback image saved locally', {
          artWorkId: artWork._id,
          version: artWork.currentVersion,
          filename,
          filePath,
        });
        const savedPath = `/uploads/production/artwork-feedback/${filename}`;
        savedPaths.push(savedPath);
        annotationPublicLinks.push(this._buildPublicAssetUrl(savedPath, publicUrlContext));

        // Upload to Google Drive if a folder URL or folder ID exists.
        if (driveFolder) {
          try {
            const driveLink = await googleDriveService.uploadFile(driveFolder, filePath, filename);
            if (driveLink) {
              annotationDriveLinks.push(driveLink);
              logger.info(`Feedback image uploaded to Drive: ${filename}`);
            } else {
              logger.warn(`Feedback image was saved locally but no Drive link was returned: ${filename}`);
            }
          } catch (err) {
            logger.error(`Failed to upload feedback image ${filename} to Drive:`, err);
          }
        } else {
          logger.warn(`Feedback image was saved locally but no Drive folder is configured for artwork ${artWork._id}`);
        }
      }

      // Store only externally usable links for the correction image.
      versionEntry.clientAnnotations = annotationPublicLinks.length > 0 ? annotationPublicLinks : annotationDriveLinks;
      artWork.markModified('versions');
     
      // Save again to store the annotations!
      await artWork.save();
    }

    logger.info('Client feedback submitted and version updated', {
      artWorkId: id,
      newVersion: artWork.currentVersion,
      decision
    });

    // Send email notification to admin/designer
    try {
      await artWork.populate('client product');
      const emailService = require('../../../utils/emailService');
      const User = require('../../../core/models/user.model');
      const adminEmail = resolveInternalAdminEmail();

      const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:3004';
      const adminLink = `${baseUrl}/admin/production/artwork/update/${artWork._id}`;
      const backendUrl = getBackendPublicUrl(baseUrl);
      const galleryLink = `${backendUrl}/art-work/${artWork._id}/feedback-images/${artWork.currentVersion}`;

      let statusColor = decision === 'Approve' ? '#1BC5BD' : (decision === 'Reject' ? '#F64E60' : '#FFA800');

      const awNumber = artWork.artWorkNumber || artWork.artWorkNo || artWork.designCode;
      const productName = artWork.product?.productName || artWork.productName || 'Artwork';
      // Use 'Re: Artwork Approval Required' so it threads with the original email sent to the client
      const subject = awNumber ? `Re: Artwork Approval [${awNumber}] - ${productName}` : `Re: Artwork Approval Required - ${productName}`;
      const annotationEmailLinks = annotationPublicLinks.length > 0 ? annotationPublicLinks : annotationDriveLinks;
      logger.info('Artwork feedback email annotation links', {
        artWorkId: artWork._id,
        version: artWork.currentVersion,
        annotationEmailLinks,
      });
      const html = `
        <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ffffff; padding: 20px 0; font-family: Arial, sans-serif;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px;">
          <div style="text-align: center; margin-bottom: 20px;">
            <h2 style="color: #1e3a8a; margin: 0;">Artwork Feedback Received</h2>
            <div style="display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; margin-top: 10px;">
              VERSION ${artWork.currentVersion}
            </div>
          </div>
         
          <p>The client <strong>${artWork.client?.clientName || 'Client'}</strong> has reviewed the artwork for <strong>${productName}</strong>.</p>
         
          <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid ${statusColor};">
            <p style="margin: 0; font-weight: bold; color: #374151;">Decision: <span style="color: ${statusColor};">${decision}</span></p>
            ${notes ? `<p style="margin: 10px 0 0 0; font-size: 14px; color: #6b7280;"><strong>Notes:</strong> ${notes}</p>` : ''}
           
            ${(annotationEmailLinks && annotationEmailLinks.length > 0) ? `
              <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #e5e7eb;">
                <p style="margin: 0 0 10px 0; font-weight: bold; color: #374151;">Client's Drawings & Feedback:</p>
                <div style="margin-top: 10px;">
                  <a href="${galleryLink}" style="display: inline-block; background-color: #1e3a8a; color: #ffffff; padding: 10px 20px; text-decoration: none; border-radius: 6px; font-weight: bold;">View All Annotated Images</a>
                </div>
              </div>
            ` : ''}

            ${versionEntry.clientName ? `
              <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #e5e7eb;">
                <p style="margin: 0 0 10px 0; font-weight: bold; color: #374151;">Authorized Signature:</p>
                <p style="margin: 5px 0 0 0; font-size: 16px; color: #1e3a8a; font-family: serif; font-style: italic;">${versionEntry.clientName}</p>
                <p style="margin: 5px 0 0 0; font-size: 12px; color: #6b7280;">Action Time: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short', hour12: false })}</p>
              </div>
            ` : ''}
          </div>
          ${generateEmailTrackingFooter(artWork, `Feedback Received (${decision})`)}
        </td>
          </tr>
        </table>
      `;

      let designerEmail = null;
      if (versionEntry.designerName) {
        if (versionEntry.designerName.email) {
          designerEmail = versionEntry.designerName.email;
        } else {
          const designerId = versionEntry.designerName._id || versionEntry.designerName;
          const designer = await User.findById(designerId);
          if (designer && designer.email) {
            designerEmail = designer.email;
          }
        }
      }

      const clientEmail = artWork.client?.email;
      const customEmail = artWork.sendForApproval?.email;

      const clientEmails = new Set();
      if (clientEmail) clientEmails.add(clientEmail.trim().toLowerCase());
      if (customEmail) clientEmails.add(customEmail.trim().toLowerCase());

      const clientEmailArray = Array.from(clientEmails).filter(Boolean);

      // ONLY send internal notification to the admin
      const recipients = [adminEmail];

      const threadMessageId = artWork.sendForApproval?.threadMessageId;
      const internalThreadMessageId = artWork.sendForApproval?.internalThreadMessageId || threadMessageId;
      const clientThreadIndex = artWork.sendForApproval?.clientThreadIndex;
      const internalThreadIndex = artWork.sendForApproval?.internalThreadIndex || clientThreadIndex;
      const internalFeedbackText = `Feedback Received for Artwork ${artWork.artWorkNumber || 'Artwork'} - ${productName} (Version ${artWork.currentVersion}).\nClient Decision: ${decision}${notes ? `\nNotes: ${notes}` : ''}\nClient: ${artWork.client?.clientName || 'Client'}\n\nParthOffset Team`;

      await emailService.sendEmail({
        email: recipients.join(','),
        subject,
        text: internalFeedbackText,
        html,

        ...(internalThreadMessageId && {
          inReplyTo: internalThreadMessageId,
          references: internalThreadMessageId
        }),
        headers: {
          ...(internalThreadIndex && { 'Thread-Index': generateChildThreadIndex(internalThreadIndex) })
        }
      });
      logger.info(`Feedback notification email sent to internal team (${recipients.join(',')}) for artwork ${artWork._id}`);

      if (clientEmailArray.length > 0) {
        const clientFeedbackText = `Dear ${artWork.client?.clientName || 'Client'},\n\nThank you for reviewing the artwork for ${productName}. Your feedback has been received.\n\nYour Decision: ${decision}${notes ? `\nNotes: ${notes}` : ''}\n\nOur team will process your feedback shortly.\n\nBest regards,\nParthOffset Team`;

        const clientHtml = `
          <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ffffff; padding: 20px 0; font-family: Arial, sans-serif;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px;">
            <div style="text-align: center; margin-bottom: 20px;">
              <h2 style="color: #1e3a8a; margin: 0;">Feedback Submitted Successfully</h2>
              <div style="display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; margin-top: 10px;">
                VERSION ${artWork.currentVersion}
              </div>
            </div>
           
            <p>Dear <strong>${artWork.client?.clientName || 'Client'}</strong>,</p>
            <p>Thank you for reviewing the artwork for <strong>${productName}</strong>. Your feedback has been received.</p>
           
            <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid ${statusColor};">
              <p style="margin: 0; font-weight: bold; color: #374151;">Your Decision: <span style="color: ${statusColor};">${decision}</span></p>
              ${notes ? `<p style="margin: 10px 0 0 0; font-size: 14px; color: #6b7280;"><strong>Notes:</strong> ${notes}</p>` : ''}
            </div>

            ${versionEntry.clientName ? `
              <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #e5e7eb;">
                <p style="margin: 0 0 10px 0; font-weight: bold; color: #374151;">Your Authorized Signature:</p>
                <p style="margin: 5px 0 0 0; font-size: 16px; color: #1e3a8a; font-family: serif; font-style: italic;">${versionEntry.clientName}</p>
                <p style="margin: 5px 0 0 0; font-size: 12px; color: #6b7280;">Action Time: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short', hour12: false })}</p>
              </div>
            ` : ''}

            <p>Our team will process your feedback shortly.</p>
            <br>
            <p>Best regards,</p>
            <p><strong>ParthOffset Team</strong></p>
            ${generateEmailTrackingFooter(artWork, `Feedback Submitted (${decision})`)}
          </td>
          </tr>
        </table>
        `;

        await emailService.sendEmail({
          email: clientEmailArray.join(','),
          subject: subject,
          text: clientFeedbackText,
          html: clientHtml,

          ...(threadMessageId && {
            inReplyTo: threadMessageId,
            references: threadMessageId
          }),
          headers: {
            ...(clientThreadIndex && { 'Thread-Index': generateChildThreadIndex(clientThreadIndex) })
          }
        });
        logger.info(`Feedback confirmation email sent to client (${clientEmailArray.join(',')}) for artwork ${artWork._id}`);
      }

    } catch (emailErr) {
      logger.error('Failed to send feedback notification email:', emailErr);
    }

    return artWork;
  }

  _detectDeviceType(userAgent = '') {
    const ua = String(userAgent || '').toLowerCase();
    if (/mobile|android|iphone|ipad|ipod|blackberry|iemobile|opera mini|tablet/i.test(ua)) {
      return 'mobile';
    }
    return 'desktop';
  }

  async validateApprovalAccess(id, version, token, isSubmit = false, sessionCookieValue = null, deviceType = null, isAdminRequest = false) {
    const requestedVersion = Number(version);
    if (!token) {
      throw ApiError.forbidden('Invalid link parameters.');
    }

    let artWork = await ArtWork.findById(id).populate(this.options.defaultPopulate);
    if (!artWork && mongoose.Types.ObjectId.isValid(id)) {
      artWork = await ArtWork.findOne({ "versions._id": id }).populate(this.options.defaultPopulate);
    }
    if (!artWork && token) {
      artWork = await ArtWork.findOne({
        $or: [
          { "versions.approvalToken": token },
          { "versions.approvalTokens.token": token }
        ]
      }).populate(this.options.defaultPopulate);
    }

    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    let versionEntry = null;
    let matchingTokenInfo = null;
   
    // First check for token in approvalTokens array (new multi-token system)
    if (requestedVersion) {
      versionEntry = artWork.versions?.find((v) => {
        if (v.versionNumber !== requestedVersion) return false;
        // Check if token is in approvalTokens array
        if (v.approvalTokens && Array.isArray(v.approvalTokens)) {
          const found = v.approvalTokens.find(t => t.token === token);
          if (found) {
            matchingTokenInfo = found;
            return true;
          }
        }
        // Backward compatibility: check single approvalToken
        if (v.approvalToken === token) {
          return true;
        }
        return false;
      });
    }
    if (!versionEntry) {
      versionEntry = artWork.versions?.find((v) => {
        // Check if token is in approvalTokens array
        if (v.approvalTokens && Array.isArray(v.approvalTokens)) {
          const found = v.approvalTokens.find(t => t.token === token);
          if (found) {
            matchingTokenInfo = found;
            return true;
          }
        }
        // Backward compatibility: check single approvalToken
        if (v.approvalToken === token) {
          return true;
        }
        return false;
      });
    }

    // Fallback: If token not matched but requestedVersion is present or artwork versions exist, allow Read-Only viewing of that version
    if (!versionEntry && requestedVersion) {
      versionEntry = artWork.versions?.find((v) => v.versionNumber === Number(requestedVersion));
    }
    if (!versionEntry && artWork.versions && artWork.versions.length > 0) {
      versionEntry = artWork.versions[artWork.versions.length - 1];
    }

    // 1. Basic Token Validation (Allows Read-Only Access)
    if (!versionEntry) {
      throw ApiError.forbidden('This approval link is invalid or expired.');
    }

    const sameVersionEntries = (artWork.versions || []).filter(v => v.versionNumber === versionEntry.versionNumber);
    const latestEntryForThisVersion = sameVersionEntries[sameVersionEntries.length - 1];
    const isLatestEntryForVersion = (versionEntry._id && latestEntryForThisVersion?._id)
      ? (versionEntry._id.toString() === latestEntryForThisVersion._id.toString())
      : (versionEntry === latestEntryForThisVersion);
    const isCurrentVersion = versionEntry.versionNumber === artWork.currentVersion;
    const isReadOnlyLink = !isCurrentVersion || !isLatestEntryForVersion || (matchingTokenInfo && matchingTokenInfo.recipientType === 'viewer');

    if (isReadOnlyLink) {
      if (isSubmit) {
        if (matchingTokenInfo && matchingTokenInfo.recipientType === 'viewer') {
          throw ApiError.forbidden('Viewers are not allowed to submit decisions or feedback.');
        }
        throw ApiError.forbidden('This link is no longer active because a newer link has been sent.');
      }
      return { artWork, versionEntry, sessionIdToSet: null, isViewerMode: matchingTokenInfo?.recipientType === 'viewer', isReadOnlyLink: true, isLatestLink: false };
    }

    // Admin requests bypass session locking checks
    if (isAdminRequest) {
      return { artWork, versionEntry, sessionIdToSet: null, isViewerMode: false, isReadOnlyLink, isLatestLink: isCurrentVersion && isLatestEntryForVersion };

    }

    const effectiveDeviceType = deviceType || this._detectDeviceType();
    if (!['mobile', 'desktop'].includes(effectiveDeviceType)) {
      throw ApiError.forbidden('Unable to detect device type for approval lock.');
    }

    // Get the approval sessions from the matching token info or fall back to version's approvalSessions
    let currentSession = {};
    if (matchingTokenInfo) {
      // Use token-specific approval sessions
      matchingTokenInfo.approvalSessions = matchingTokenInfo.approvalSessions || { mobile: {}, desktop: {} };
      currentSession = matchingTokenInfo.approvalSessions[effectiveDeviceType] || {};
    } else {
      // Backward compatibility: use version's approvalSessions
      versionEntry.approvalSessions = versionEntry.approvalSessions || { mobile: {}, desktop: {} };
      currentSession = versionEntry.approvalSessions[effectiveDeviceType] || {};
    }
    const otherDeviceType = effectiveDeviceType === 'mobile' ? 'desktop' : 'mobile';

    const hasFinalDecision = versionEntry.clientDecision && String(versionEntry.clientDecision).toLowerCase() !== 'pending';

    const isOldVersionReadOnly = !isSubmit && requestedVersion && requestedVersion !== artWork.currentVersion;
    if (isOldVersionReadOnly) {

      return { artWork, versionEntry, sessionIdToSet: null, isViewerMode: matchingTokenInfo?.recipientType === 'viewer', isReadOnlyLink: true, isLatestLink: false };

    }

    if (!sessionCookieValue) {
      if (currentSession.sessionId && !hasFinalDecision) {
        throw ApiError.forbidden('This approval link can only be opened from the original device/browser that first opened it.');
      }

      if (hasFinalDecision && !isSubmit) {
        const newSessionId = crypto.randomBytes(24).toString('hex');
        if (matchingTokenInfo) {
          matchingTokenInfo.approvalSessions[effectiveDeviceType] = {
            sessionId: newSessionId,
            createdAt: new Date(),
          };
        } else {
          versionEntry.approvalSessions[effectiveDeviceType] = {
            sessionId: newSessionId,
            createdAt: new Date(),
          };
        }
        await artWork.save();

        // Return sessionId so controller can set cookie for the submitted version if needed

        return { artWork, versionEntry, sessionIdToSet: newSessionId, isViewerMode: matchingTokenInfo?.recipientType === 'viewer', isReadOnlyLink: false, isLatestLink: true };

      }

      if (!currentSession.sessionId && !hasFinalDecision) {
        const newSessionId = crypto.randomBytes(24).toString('hex');
        if (matchingTokenInfo) {
          matchingTokenInfo.approvalSessions[effectiveDeviceType] = {
            sessionId: newSessionId,
            createdAt: new Date(),
          };
        } else {
          versionEntry.approvalSessions[effectiveDeviceType] = {
            sessionId: newSessionId,
            createdAt: new Date(),
          };
        }
        await artWork.save();

        // Return sessionId so controller can set cookie

        return { artWork, versionEntry, sessionIdToSet: newSessionId, isViewerMode: matchingTokenInfo?.recipientType === 'viewer', isReadOnlyLink: false, isLatestLink: true };

      }
    }

    if (hasFinalDecision && !isSubmit) {

      return { artWork, versionEntry, sessionIdToSet: null, isViewerMode: matchingTokenInfo?.recipientType === 'viewer', isReadOnlyLink: true, isLatestLink: false };

    }

    if (sessionCookieValue && sessionCookieValue !== currentSession.sessionId && !hasFinalDecision) {
      throw ApiError.forbidden('This approval link can only be used from the original device/browser that first opened it.');
    }

    // 2. Strict Validation for Submission (Prevents double-submission)
    if (isSubmit) {
      if (matchingTokenInfo && matchingTokenInfo.recipientType === 'viewer') {
        throw ApiError.forbidden('Viewers are not allowed to submit decisions or feedback.');
      }
      const isCurrentVersion = requestedVersion === artWork.currentVersion;
      const isPendingDecision = !versionEntry.clientDecision || versionEntry.clientDecision === 'Pending';
      const isApproved = artWork.artWorkStatus === 'approved';

      if (!isCurrentVersion || !isPendingDecision || isApproved) {
        throw ApiError.forbidden('This version has already been submitted or approved. You cannot submit again.');
      }
    }

    return { artWork, versionEntry, sessionIdToSet: null, isViewerMode: matchingTokenInfo?.recipientType === 'viewer', isReadOnlyLink, isLatestLink: isCurrentVersion && isLatestEntryForVersion };
  }

  /**
   * Extract file links from a public Google Drive folder with version filtering
   * @param {string} folderUrl
   * @param {number} version
   * @returns {Promise<string[]>}
   */
  async getFileIdsFromFolder(folderUrl, version) {
    try {
      const googleDriveService = require('../../../utils/googleDrive');
      return await googleDriveService.getVersionFiles(folderUrl, version);
    } catch (error) {
      logger.error('Error in getFileIdsFromFolder:', error);
      return [];
    }
  }

  /**
   * Send Google Drive links to client via email
   * @param {string} id - ArtWork ID
   * @param {string|string[]} googleDriveLinks - The links (can be a folder link)
   * @returns {Promise<Object>}
   */
  async sendLink(id, googleDriveLinks, designerName = null, email = null, artWorkNumber = null, artworkPages = [], userId = null, viewerEmails = [], isAttachmentRequired = false) {
    const artWork = await ArtWork.findById(id).populate('client').populate('product');
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    if (artWorkNumber && String(artWorkNumber).trim() !== "") {
      const cleanNum = String(artWorkNumber).trim();
      const artworkWithMode = await ArtWork.findById(id).populate('orderMode');
      const modeName = typeof artworkWithMode?.orderMode === 'object' ? (artworkWithMode.orderMode?.name || artworkWithMode.orderMode?.mode || '') : String(artworkWithMode?.orderMode || '');
      const isRepeat = artWork.artWork === 'repeat' || artWork.orderMode === 'repeat' || modeName.toLowerCase().includes('repeat');
      await this.validateArtWorkNumber(cleanNum, id, null, isRepeat);
      artWork.artWorkNumber = cleanNum;
    }

    let linksArray = Array.isArray(googleDriveLinks) ? googleDriveLinks : [googleDriveLinks];

    // If it's a folder link, try to expand it with SMART FILTERING
    if (linksArray.length === 1 && linksArray[0].includes('/folders/')) {
      const expandedLinks = await this.getFileIdsFromFolder(linksArray[0], artWork.currentVersion || 1);
      if (expandedLinks && expandedLinks.length > 0) {
        linksArray = expandedLinks;
      }
    }

    const mainLink = Array.isArray(googleDriveLinks) ? googleDriveLinks[0] : googleDriveLinks;

    let targetEmails = new Set();
    if (email) targetEmails.add(email.trim().toLowerCase());
    if (artWork.sendForApproval?.email) targetEmails.add(artWork.sendForApproval.email.trim().toLowerCase());
    if (artWork.client?.email) targetEmails.add(artWork.client.email.trim().toLowerCase());
    if (viewerEmails && Array.isArray(viewerEmails)) {
      viewerEmails.forEach(ve => {
        if (ve) targetEmails.add(ve.trim().toLowerCase());
      });
    }

    const targetEmailArray = Array.from(targetEmails).filter(Boolean);


    // Update email, designerName, viewerEmails, and isAttachmentRequired in-memory only (will be saved in final findByIdAndUpdate below)
    if (!artWork.sendForApproval) artWork.sendForApproval = {};
    if (email) artWork.sendForApproval.email = email;
    if (designerName) artWork.sendForApproval.designerName = designerName;
    if (viewerEmails) artWork.sendForApproval.viewerEmails = viewerEmails;
    artWork.sendForApproval.isAttachmentRequired = !!isAttachmentRequired;

    // When sending for approval, ensure a version entry exists for the current version
    if (!artWork.versions) artWork.versions = [];
    let versionEntry = [...artWork.versions].reverse().find(v => v.versionNumber === artWork.currentVersion);
   
    // Generate approval tokens for each recipient
    const approvalTokens = [];
   
    // Token for client
    if (artWork.client?.email) {
      approvalTokens.push({
        token: crypto.randomBytes(24).toString('hex'),
        recipientType: 'client',
        recipientEmail: artWork.client.email.trim().toLowerCase(),
        approvalSessions: {
          mobile: { sessionId: "", createdAt: null },
          desktop: { sessionId: "", createdAt: null }
        }
      });
    }
   
    // Token for artwork email
    const artworkEmail = email || artWork.sendForApproval?.email;
    if (artworkEmail) {
      const normalizedArtworkEmail = artworkEmail.trim().toLowerCase();
      // Only add if different from client email
      if (!artWork.client?.email || normalizedArtworkEmail !== artWork.client.email.trim().toLowerCase()) {
        approvalTokens.push({
          token: crypto.randomBytes(24).toString('hex'),
          recipientType: 'artwork',
          recipientEmail: normalizedArtworkEmail,
          approvalSessions: {
            mobile: { sessionId: "", createdAt: null },
            desktop: { sessionId: "", createdAt: null }
          }
        });
      }
    }

    // Token for viewer emails
    const currentViewerEmails = viewerEmails || artWork.sendForApproval?.viewerEmails || [];
    if (Array.isArray(currentViewerEmails)) {
      currentViewerEmails.forEach(ve => {
        if (ve) {
          const normalizedVe = ve.trim().toLowerCase();
          // Avoid duplicate tokens if it's the client or artwork main email
          const isMainClient = artWork.client?.email && normalizedVe === artWork.client.email.trim().toLowerCase();
          const isMainArtwork = artworkEmail && normalizedVe === artworkEmail.trim().toLowerCase();
          if (!isMainClient && !isMainArtwork) {
            approvalTokens.push({
              token: crypto.randomBytes(24).toString('hex'),
              recipientType: 'viewer',
              recipientEmail: normalizedVe,
              isOriginalSend: true,
              approvalSessions: {
                mobile: { sessionId: "", createdAt: null },
                desktop: { sessionId: "", createdAt: null }
              }
            });
          }
        }
      });
    }
   
    logger.info("DEBUG: sendLink input and tokens:", {
      receivedViewerEmails: viewerEmails,
      currentViewerEmails,
      generatedTokens: approvalTokens.map(t => ({ email: t.recipientEmail, type: t.recipientType }))
    });
   
    // Keep backward compatibility with single token
    const approvalToken = approvalTokens.length > 0 ? approvalTokens[0].token : crypto.randomBytes(24).toString('hex');

    const resolvedInitialViewers = Array.isArray(currentViewerEmails) ? currentViewerEmails.filter(Boolean) : [];

    // Always prioritize the userId (user who is currently sending the link) over any designerName from the request
    const designerToUse = userId || designerName || artWork.sendForApproval?.designerName;
    if (!versionEntry) {
      versionEntry = {
        versionNumber: artWork.currentVersion || 1,
        artworkImage: artWork.artworkImage,
        googleDriveLink: mainLink,
        googleDriveLinks: linksArray,
        approvalToken,
        approvalTokens,
        initialViewerEmails: resolvedInitialViewers,
        designerName: designerToUse,
        actualDesignerName: designerName || artWork.sendForApproval?.designerName || userId,
        sentAt: new Date(),
        clientDecision: 'Pending',
        artworkPages: artworkPages || []
      };
      artWork.versions.push(versionEntry);
    } else {
      // If the current version already has a decision (e.g. Need Correction),
      // we must not overwrite it. We increment to a new version instead.
      if (versionEntry.clientDecision && !["Pending", "pending", ""].includes(versionEntry.clientDecision)) {
        artWork.currentVersion = (artWork.currentVersion || 1) + 1;
        versionEntry = {
          versionNumber: artWork.currentVersion,
          artworkImage: artWork.artworkImage,
          googleDriveLink: mainLink,
          googleDriveLinks: linksArray,
          approvalToken,
          approvalTokens,
          initialViewerEmails: resolvedInitialViewers,
          designerName: designerToUse,
          actualDesignerName: designerName || artWork.sendForApproval?.designerName || userId,
          sentAt: new Date(),
          clientDecision: 'Pending',
          isAttachmentRequired: !!artWork.sendForApproval?.isAttachmentRequired,
          artworkPages: artworkPages || []
        };
        artWork.versions.push(versionEntry);
      } else {
        // We push a new entry instead of overwriting, so that we can maintain history of links sent for the same version
        versionEntry = {
          versionNumber: artWork.currentVersion,
          artworkImage: artWork.artworkImage,
          googleDriveLink: mainLink,
          googleDriveLinks: linksArray,
          approvalToken,
          approvalTokens,
          initialViewerEmails: resolvedInitialViewers,
          designerName: designerToUse,
          actualDesignerName: designerName || artWork.sendForApproval?.designerName || userId,
          sentAt: new Date(),
          clientDecision: 'Pending',
          isAttachmentRequired: !!artWork.sendForApproval?.isAttachmentRequired,
          artworkPages: artworkPages || []
        };
        artWork.versions.push(versionEntry);
      }
    }

    // Ensure only the newly added version entry gets the new artwork image and pages,
    // preserving the historical artwork image and pages of older entries.
    if (artWork.versions) {
      artWork.versions = artWork.versions.map((v, idx) => {
        if (v.versionNumber === artWork.currentVersion) {
          const isNewEntry = idx === artWork.versions.length - 1;
          if (isNewEntry) {
            return {
              ...v,
              artworkImage: artWork.artworkImage,
              artworkPages: artworkPages || v.artworkPages || []
            };
          }
          return v;
        }
        return v;
      });
    }

    // Ensure URLs have lowercase http/https scheme to look professional
    linksArray = linksArray.map(link => {
      if (typeof link === 'string') {
        return link.replace(/^([Hh][Tt][Tt][Pp][Ss]?):\/\//, (match, p1) => `${p1.toLowerCase()}://`);
      }
      return link;
    });

    const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:3004';
    const approvalLink = `${baseUrl}/public/art-work/approval/${artWork._id}?version=${artWork.currentVersion}&token=${approvalToken}`;

    // Use a consistent subject line to ensure all versions group together in one email thread
    const awNumber = artWork.artWorkNumber || artWork.artWorkNo || artWork.designCode;
    const productName = artWork.product?.productName || artWork.productName || 'Artwork';
    const subject = awNumber ? `Artwork Approval [${awNumber}] - ${productName}` : `Artwork Approval Required - ${productName}`;
    const html = `
      <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ffffff; padding: 20px 0; font-family: Arial, sans-serif;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px;">
        <div style="text-align: center; margin-bottom: 25px;">
          <h2 style="color: #1e3a8a; margin: 0;">Artwork Approval Required</h2>
          <div style="display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; margin-top: 10px;">
            VERSION ${artWork.currentVersion}
          </div>
        </div>
       
        <p>Dear ${artWork.client?.clientName || 'Client'},</p>
        <p>Your artwork for <strong>${productName}</strong> is ready for review.</p>
       
        <div style="text-align: center; margin: 25px 0;">
          <a href="${approvalLink}" style="display: inline-block; padding: 16px 32px; background-color: #2563eb; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px; box-shadow: 0 4px 6px -1px rgba(37, 99, 235, 0.2);">
            Click Here to Review & Provide Feedback
          </a>
          <p style="margin-top: 12px; font-size: 13px; color: #4b5563; font-style: italic;">
            (You can draw directly on the artwork to mark any corrections)
          </p>
        </div>
       
        <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid #2563eb;">
          <p style="margin: 0; font-weight: bold; color: #374151;">Revision Details:</p>
          <ul style="margin: 8px 0 0 0; font-size: 14px; color: #4b5563; padding-left: 20px;">
             <li><strong>Version:</strong> ${artWork.currentVersion}</li>
             <li><strong>Action Required:</strong> Please check the updated design and provide your approval or feedback.</li>
             <li><strong>Sent At:</strong> ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short', hour12: false })}</li>
          </ul>
        </div>

        <p style="margin-bottom: 5px;">Best regards,</p>
        <p style="margin-top: 0;"><strong>ParthOffset Team</strong></p>
        ${generateEmailTrackingFooter(artWork, `Artwork Approval Required`)}
      </td>
          </tr>
        </table>
    `;

    const senderDomain = getSenderDomain();
    const baseMessageId = `<artwork-${artWork._id}-v1@${senderDomain}>`;
    const isFirstVersion = artWork.versions.length === 1 && artWork.versions[0].versionNumber === 1;

    const User = require('../../../core/models/user.model');
    let designerEmail = null;
    const resolvedDesignerId = designerName || userId || artWork.sendForApproval?.designerName;
    if (resolvedDesignerId) {
      const designer = await User.findById(resolvedDesignerId);
      if (designer && designer.email) {
        designerEmail = designer.email;
      }
    }

    const adminEmail = resolveInternalAdminEmail();
    const ccList = [adminEmail];

    if (targetEmailArray.length === 0) {
      throw ApiError.badRequest('No valid email addresses found to send the link.');
    }

    let emailResult = { success: false };
    let threadMessageId = artWork.sendForApproval?.threadMessageId;
    let internalThreadMessageId = artWork.sendForApproval?.internalThreadMessageId;
    let clientThreadIndex = artWork.sendForApproval?.clientThreadIndex;
    let internalThreadIndex = artWork.sendForApproval?.internalThreadIndex;
    let isThreadBaseIdGenerated = false;

    if (!threadMessageId) {
      threadMessageId = `<artwork-thread-${artWork._id}-${Date.now()}@${senderDomain}>`;
      internalThreadMessageId = `<artwork-internal-${artWork._id}-${Date.now()}@${senderDomain}>`;
      isThreadBaseIdGenerated = true;
      clientThreadIndex = crypto.randomBytes(22).toString('hex');
      internalThreadIndex = crypto.randomBytes(22).toString('hex');
    }

    // Send separate emails to each recipient with their unique token
    let firstSuccess = false;
    for (const tokenInfo of approvalTokens) {
      const recipientEmail = tokenInfo.recipientEmail;
      const recipientApprovalLink = `${baseUrl}/public/art-work/approval/${artWork._id}?version=${artWork.currentVersion}&token=${tokenInfo.token}`;
     
      const recipientName = tokenInfo.recipientType === 'client'
        ? (artWork.client?.clientName || 'Client')
        : 'Recipient';
     
      const recipientText = `Dear ${recipientName},\n\nThe artwork for ${productName} (Version ${artWork.currentVersion}) is ready for your review.\n\nPlease review and provide your feedback by opening the link below:\n${recipientApprovalLink}\n\nRevision Details:\n- Artwork No: ${awNumber || '-'}\n- Product: ${productName}\n- Version: ${artWork.currentVersion}\n- Action Required: Please check the updated design and provide your approval or feedback.\n\nBest regards,\nParthOffset Team`;

      const recipientHtml = `
        <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ffffff; padding: 20px 0; font-family: Arial, sans-serif;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px;">
          <div style="text-align: center; margin-bottom: 25px;">
            <h2 style="color: #1e3a8a; margin: 0;">Artwork Approval Required</h2>
            <div style="display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; margin-top: 10px;">
              VERSION ${artWork.currentVersion}
            </div>
          </div>
         
          <p>Dear ${recipientName},</p>
          <p>The artwork for <strong>${productName}</strong> is ready for review.</p>
         
          <div style="text-align: center; margin: 25px 0;">
            <a href="${recipientApprovalLink}" style="display: inline-block; padding: 16px 32px; background-color: #2563eb; color: #ffffff; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px; box-shadow: 0 4px 6px -1px rgba(37, 99, 235, 0.2);">
              Click Here to Review & Provide Feedback
            </a>
            <p style="margin-top: 12px; font-size: 13px; color: #4b5563; font-style: italic;">
              (You can draw directly on the artwork to mark any corrections)
            </p>
          </div>
         
          <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid #2563eb;">
            <p style="margin: 0; font-weight: bold; color: #374151;">Revision Details:</p>
            <ul style="margin: 8px 0 0 0; font-size: 14px; color: #4b5563; padding-left: 20px;">
               <li><strong>Version:</strong> ${artWork.currentVersion}</li>
               <li><strong>Action Required:</strong> Please check the updated design and provide your approval or feedback.</li>
               <li><strong>Sent At:</strong> ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short', hour12: false })}</li>
            </ul>
          </div>

          <p style="margin-bottom: 5px;">Best regards,</p>
          <p style="margin-top: 0;"><strong>ParthOffset Team</strong></p>
          ${generateEmailTrackingFooter(artWork, `Artwork Approval Required`)}
        </td>
          </tr>
        </table>
      `;
     
      const res = await emailService.sendEmail({
        email: recipientEmail,
        subject,
        text: recipientText,
        html: recipientHtml,

        ...(!isThreadBaseIdGenerated ? {
          inReplyTo: threadMessageId,
          references: threadMessageId
        } : {
          messageId: threadMessageId
        }),
        headers: {
          ...(clientThreadIndex && { 'Thread-Index': clientThreadIndex })
        }
      });

      if (res.success) {
        emailResult = res;
        // CRITICAL: Capture the actual Message-ID assigned by the SMTP server
        if (isThreadBaseIdGenerated && res.messageId && !firstSuccess) {
          threadMessageId = res.messageId;
          firstSuccess = true;
        }
      }
    }
   
    // Fallback: If no approvalTokens were generated, send email with backward-compatible single token
    if (approvalTokens.length === 0) {
      const fallbackText = `Dear Client,\n\nThe artwork for ${productName} (Version ${artWork.currentVersion}) is ready for review.\n\nPlease review and provide your feedback by opening the link below:\n${approvalLink}\n\nBest regards,\nParthOffset Team`;

      const res = await emailService.sendEmail({
        email: targetEmailArray.join(','),
        subject,
        text: fallbackText,
        html,

        ...(!isThreadBaseIdGenerated ? {
          inReplyTo: threadMessageId,
          references: threadMessageId
        } : {
          messageId: threadMessageId
        }),
        headers: {
          ...(clientThreadIndex && { 'Thread-Index': clientThreadIndex })
        }
      });

      if (res.success) {
        emailResult = res;
        if (isThreadBaseIdGenerated && res.messageId) {
          threadMessageId = res.messageId;
        }
      }
    }

    if (ccList.length > 0) {
      const internalText = `Dear Internal Team,\n\nThe artwork for ${productName} has been sent to the client (${artWork.client?.clientName || 'Client'}) for review.\n\nVersion: ${artWork.currentVersion}\n\nBest regards,\nParthOffset Team`;

      const internalHtml = `
      <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ffffff; padding: 20px 0; font-family: Arial, sans-serif;">
        <tr>
          <td align="center">
            <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px;">
        <div style="text-align: center; margin-bottom: 20px;">
          <h2 style="color: #1e3a8a; margin: 0;">Artwork Sent to Client</h2>
          <div style="display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; margin-top: 10px;">
            VERSION ${artWork.currentVersion}
          </div>
        </div>
       
        <p>Dear Internal Team,</p>
        <p>The artwork for <strong>${productName}</strong> has been sent to the client (<strong>${artWork.client?.clientName || 'Client'}</strong>) for review.</p>
       
        ${linksArray.length > 0 ? `
        <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid #1e3a8a;">
          <p style="margin: 0; font-weight: bold; color: #374151;">Artwork Files (View Only):</p>
          <ul style="margin-top: 5px; margin-bottom: 0;">
            ${linksArray.map(link => `<li><a href="${link}">${link}</a></li>`).join('')}
          </ul>
        </div>
        ` : ''}
       
        <p>This is an automated notification.</p>
        ${generateEmailTrackingFooter(artWork, `Artwork Sent to Client`)}
      </td>
          </tr>
        </table>
      `;

      const internalRes = await emailService.sendEmail({
        email: ccList.join(','),
        subject,
        text: internalText,
        html: internalHtml,

        ...(!isThreadBaseIdGenerated ? {
          inReplyTo: internalThreadMessageId || threadMessageId,
          references: internalThreadMessageId || threadMessageId
        } : {
          messageId: internalThreadMessageId || threadMessageId
        }),
        headers: {
          ...(internalThreadIndex && { 'Thread-Index': internalThreadIndex })
        }
      });

      if (internalRes.success && isThreadBaseIdGenerated && internalRes.messageId) {
        internalThreadMessageId = internalRes.messageId;
      }
    }



    if (!emailResult.success) {
      throw ApiError.internal(`Failed to send email: ${emailResult.error || 'Please try again.'}`);
    }

    // Build the update payload explicitly to avoid populating false-positive audit diffs.
    // IMPORTANT: artWork was fetched with .populate('client').populate('product'), so calling
    // artWork.save() would cause the audit plugin's pre('save') hook to compare populated objects
    // (e.g. { clientName: 'ABC' }) against raw ObjectIds from DB — creating fake "Client Name, Product"
    // audit entries. We use findByIdAndUpdate instead to avoid this entirely.
    const sendForApprovalNow = new Date();
    const sendForApprovalUpdate = {
      googleDriveLink: mainLink,
      googleDriveLinks: linksArray,
      artworkPages: artworkPages || [],
      status: 'yes',
      date: sendForApprovalNow,
      dateAndTime: sendForApprovalNow,
      // Preserve existing fields
      designerName: designerToUse,
      threadMessageId: artWork.sendForApproval?.threadMessageId,
      internalThreadMessageId: artWork.sendForApproval?.internalThreadMessageId,
      clientThreadIndex: artWork.sendForApproval?.clientThreadIndex,
      internalThreadIndex: artWork.sendForApproval?.internalThreadIndex,
      email: email || artWork.sendForApproval?.email || '',
      viewerEmails: viewerEmails || artWork.sendForApproval?.viewerEmails || [],
      isAttachmentRequired: !!isAttachmentRequired,
    };

    if (isThreadBaseIdGenerated) {
      const cleanThreadId = threadMessageId ? (threadMessageId.startsWith('<') ? threadMessageId : `<${threadMessageId}>`) : null;
      const cleanInternalId = internalThreadMessageId ? (internalThreadMessageId.startsWith('<') ? internalThreadMessageId : `<${internalThreadMessageId}>`) : null;

      if (cleanThreadId) sendForApprovalUpdate.threadMessageId = cleanThreadId;
      if (cleanInternalId) sendForApprovalUpdate.internalThreadMessageId = cleanInternalId;
      if (clientThreadIndex) sendForApprovalUpdate.clientThreadIndex = clientThreadIndex;
      if (internalThreadIndex) sendForApprovalUpdate.internalThreadIndex = internalThreadIndex;
    }

    // Determine artWorkStatus
    if (artWork.correctionInformation) {
      artWork.correctionInformation.markAsFinalRevision = false;
    }
    const statusObj = {
      versions: artWork.versions,
      currentVersion: artWork.currentVersion,
      artWorkStatus: artWork.artWorkStatus,
      sendForApproval: sendForApprovalUpdate,
      correctionInformation: {
        ...(artWork.correctionInformation ? (artWork.correctionInformation.toObject?.() || artWork.correctionInformation) : {}),
        markAsFinalRevision: false,
      },
    };
    syncArtWorkStatus(statusObj);
    let newArtWorkStatus = statusObj.artWorkStatus || 'approval_pending';
    if (newArtWorkStatus !== 'approved' || statusObj.sendForApproval?.status === 'yes') {
      newArtWorkStatus = 'approval_pending';
    }

    const updatePayload = {
      sendForApproval: sendForApprovalUpdate,
      versions: artWork.versions,
      artWorkStatus: newArtWorkStatus,
      currentVersion: artWork.currentVersion,
      isApprovalCancelled: false,
      'correctionInformation.markAsFinalRevision': false,
    };
    // Each artwork approval/client-sending cycle starts with a fresh set of Reminders (1 to 5).
    // Previous reminder history remains 100% preserved in reminderLogs and Version History.
    const currentVer = artWork.currentVersion || 1;
    const existingRemindersForVersion = (artWork.reminders || []).filter(
      r => r.versionNumber === currentVer
    );
    if (existingRemindersForVersion.length === 0) {
      updatePayload.reminders = [1, 2, 3, 4, 5].map(n => ({
        reminderNumber: n,
        versionNumber: currentVer,
        status: 'Pending',
        sentAt: null,
        sentBy: null,
        recipients: []
      }));
    } else {
      updatePayload.reminders = existingRemindersForVersion;
    }

    if (artWorkNumber && String(artWorkNumber).trim() !== '') {
      updatePayload.artWorkNumber = String(artWorkNumber).trim();
    }
    if (userId) {
      updatePayload.updatedBy = userId;
    }

    await ArtWork.findByIdAndUpdate(
      id,
      updatePayload,
      { new: true, context: { userId, reason: 'Sent to Client' } }
    );

    logger.info('Google Drive links sent to client(s)', {
      artWorkId: id,
      clientEmails: targetEmailArray,
      linksCount: linksArray.length,
      approvalLink
    });

    return { success: true, message: 'Email sent successfully', approvalLink };
  }

  /**
   * Send Reminder email for Artwork approval
   * @param {string} id - ArtWork ID
   * @param {number} reminderNumber - Reminder number (1 to 5)
   * @param {string} userId - User ID who triggered reminder
   * @returns {Promise<Object>}
   */
  async sendReminder(id, reminderNumber, userId = null) {
    const artWork = await ArtWork.findById(id).populate('client').populate('product');
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    if (artWork.sendForApproval?.status !== 'yes') {
      throw ApiError.badRequest('Artwork is not sent for approval.');
    }

    const num = Number(typeof reminderNumber === 'object' ? reminderNumber.reminderNumber : reminderNumber);
    if (!num || num < 1 || num > 5) {
      throw ApiError.badRequest('Invalid reminder number. Must be between 1 and 5.');
    }

    const payloadObj = typeof reminderNumber === 'object' ? reminderNumber : {};
    const bodyViewerEmails = Array.isArray(payloadObj.viewerEmails) ? payloadObj.viewerEmails.filter(Boolean) : [];
    const bodyEmail = payloadObj.email;
    const bodyDesignerName = payloadObj.designerName;

    if (!artWork.sendForApproval) {
      artWork.sendForApproval = {};
    }
    if (bodyEmail) artWork.sendForApproval.email = bodyEmail;
    if (bodyDesignerName) artWork.sendForApproval.designerName = bodyDesignerName;

    const existingViewers = artWork.sendForApproval.viewerEmails || [];
    const combinedViewers = Array.from(new Set([...existingViewers, ...bodyViewerEmails]));
    artWork.sendForApproval.viewerEmails = combinedViewers;

    const currentVer = artWork.currentVersion || 1;
    const reminders = (artWork.reminders || []).filter(r => r.versionNumber === currentVer || !r.versionNumber);

    // Check if previous reminders were sent for current cycle (1 to 5)
    for (let i = 1; i < num; i++) {
      const prevRem = reminders.find(r => r.reminderNumber === i);
      if (!prevRem || prevRem.status !== 'Sent') {
        throw ApiError.badRequest(`Reminder ${num} cannot be sent until Reminder ${i} is sent.`);
      }
    }

    const targetRem = reminders.find(r => r.reminderNumber === num);
    if (targetRem && targetRem.status === 'Sent') {
      throw ApiError.badRequest(`Reminder ${num} has already been sent.`);
    }

    const versions = artWork.versions || [];
    const versionEntry = [...versions].reverse().find(v => v.versionNumber === currentVer);
    if (!versionEntry) {
      throw ApiError.notFound(`Version ${currentVer} not found for this artwork.`);
    }

    const hasDecision = versionEntry.clientDecision && !['Pending', 'pending', ''].includes(versionEntry.clientDecision) && !versionEntry.clientDecision.startsWith('Reminder #');
    if (artWork.artWorkStatus !== 'approval_pending' || hasDecision) {
      throw ApiError.badRequest('Reminders cannot be sent after client decision. Please send a new revision to client first.');
    }

    const crypto = require('crypto');
    if (!versionEntry.approvalTokens) {
      versionEntry.approvalTokens = [];
    }

    // Ensure client token exists (check by recipientEmail to prevent duplicate tokens for same email)
    const clientEmailToUse = (bodyEmail || artWork.sendForApproval?.email || artWork.client?.email || '').trim().toLowerCase();
    if (clientEmailToUse && !versionEntry.approvalTokens.some(t => t.recipientEmail?.toLowerCase() === clientEmailToUse)) {
      versionEntry.approvalTokens.push({
        token: versionEntry.approvalToken || crypto.randomBytes(24).toString('hex'),
        recipientType: 'client',
        recipientEmail: clientEmailToUse
      });
    }

    // Ensure every viewer email has an active token in versionEntry, explicitly tagged for reminder
    for (const ve of combinedViewers) {
      const cleanVe = String(ve).trim().toLowerCase();
      if (!cleanVe) continue;
      const existingToken = versionEntry.approvalTokens.find(t => t.recipientEmail?.toLowerCase() === cleanVe);
      if (!existingToken) {
        versionEntry.approvalTokens.push({
          token: crypto.randomBytes(24).toString('hex'),
          recipientType: 'viewer',
          recipientEmail: cleanVe,
          isReminderOnly: true,
          forReminder: num
        });
      } else {
        const isInitial = Array.isArray(versionEntry.initialViewerEmails) && versionEntry.initialViewerEmails.map(e => String(e).toLowerCase().trim()).includes(cleanVe);
        if (!isInitial && !existingToken.isOriginalSend) {
          existingToken.isReminderOnly = true;
          existingToken.forReminder = existingToken.forReminder || num;
        }
      }
    }

    // Deduplicate approvalTokens by recipientEmail to prevent multiple tokens for the same email
    const seenTokenEmails = new Set();
    versionEntry.approvalTokens = versionEntry.approvalTokens.filter(t => {
      const emailLower = (t.recipientEmail || '').trim().toLowerCase();
      if (!emailLower || seenTokenEmails.has(emailLower)) return false;
      seenTokenEmails.add(emailLower);
      return true;
    });

    artWork.markModified('versions');
    artWork.markModified('sendForApproval');

    const approvalToken = versionEntry?.approvalToken || (versionEntry?.approvalTokens?.[0]?.token) || '';
    const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:3004';
    const approvalLink = approvalToken
      ? `${baseUrl}/public/art-work/approval/${artWork._id}?version=${currentVer}&token=${approvalToken}`
      : `${baseUrl}/public/art-work/approval/${artWork._id}`;

    const awNumber = artWork.artWorkNumber || artWork.artWorkNo || 'AW';
    const productName = artWork.product?.productName || artWork.productName || 'Artwork';
    const subject = `Reminder #${num}: Pending Approval for Artwork ${awNumber} - ${productName}`;

    let emailResult = { success: false };
    const sentDateFormatted = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short', hour12: false });
    const sentRecipients = [];
    const sentEmailSet = new Set();

    const approvalTokens = versionEntry.approvalTokens || [];

    if (approvalTokens.length > 0) {
      for (const tokenInfo of approvalTokens) {
        const recipientEmail = (tokenInfo.recipientEmail || '').trim().toLowerCase();
        // Strict Guard: Never send duplicate emails to the same recipient address
        if (!recipientEmail || sentEmailSet.has(recipientEmail)) {
          continue;
        }
        sentEmailSet.add(recipientEmail);

        const recipientApprovalLink = `${baseUrl}/public/art-work/approval/${artWork._id}?version=${currentVer}&token=${tokenInfo.token}`;
        const recipientName = tokenInfo.recipientType === 'viewer'
          ? 'Viewer'
          : (artWork.client?.clientName || 'Client');

        const recipientHtml = `
          <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="background-color: #ffffff; padding: 20px 0; font-family: Arial, sans-serif;">
            <tr>
              <td align="center">
                <table role="presentation" width="100%" border="0" cellspacing="0" cellpadding="0" style="max-width: 580px; background-color: #ffffff; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px;">
                  <div style="text-align: center; margin-bottom: 25px;">
                    <h2 style="color: #1e3a8a; margin: 0;">Artwork Approval Reminder #${num}</h2>
                    <div style="display: inline-block; background-color: #fef3c7; color: #92400e; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 13px; margin-top: 10px; text-transform: uppercase;">
                      VERSION ${currentVer} - PENDING APPROVAL
                    </div>
                  </div>

                  <p style="color: #374151; font-size: 15px;">Dear ${recipientName},</p>
                  <p style="color: #374151; font-size: 15px; line-height: 1.5;">This is reminder regarding the artwork approval for <strong>${productName}</strong> (Artwork No: <strong>${awNumber}</strong>, Version: <strong>V${currentVer}</strong>).</p>
                  <p style="color: #374151; font-size: 15px; line-height: 1.5;">We have not received your decision or feedback yet. Please review the artwork and provide your feedback so we can proceed with production without delay.</p>

                  <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid #2563eb;">
                    <ul style="margin: 0; font-size: 14px; color: #4b5563; padding-left: 20px; list-style-type: disc;">
                       <li><strong>Artwork No:</strong> ${awNumber}</li>
                       <li><strong>Product:</strong> ${productName}</li>
                       <li><strong>Version:</strong> ${currentVer}</li>
                       <li><strong>Reminder Sent At:</strong> ${sentDateFormatted}</li>
                    </ul>
                  </div>

                  <p style="margin-top: 25px; margin-bottom: 5px; color: #374151;">Best regards,</p>
                  <p style="margin-top: 0; color: #1e3a8a;"><strong>ParthOffset Team</strong></p>
                </td>
              </tr>
            </table>
        `;

        const reminderText = `Dear ${recipientName},\n\nThis is reminder #${num} regarding the artwork approval for ${productName} (Artwork No: ${awNumber}, Version: V${currentVer}).\n\nWe have not received your decision or feedback yet. Please review the artwork and provide your feedback by opening the link below:\n${recipientApprovalLink}\n\nBest regards,\nParthOffset Team`;

        const res = await emailService.sendEmail({
          email: recipientEmail,
          subject,
          text: reminderText,
          html: recipientHtml,
          ...(artWork.sendForApproval?.threadMessageId && {
            inReplyTo: artWork.sendForApproval.threadMessageId,
            references: artWork.sendForApproval.threadMessageId
          }),
          headers: {
            ...(artWork.sendForApproval?.clientThreadIndex && { 'Thread-Index': artWork.sendForApproval.clientThreadIndex })
          }
        });

        if (res.success) {
          emailResult = res;
          sentRecipients.push(recipientEmail);
        }
      }
    }

    if (!emailResult.success) {
      throw ApiError.internal(`Failed to send reminder email: ${emailResult.error || 'Please try again.'}`);
    }

    const now = new Date();
    const designerToUse = bodyDesignerName || artWork.sendForApproval?.designerName || versionEntry?.actualDesignerName || versionEntry?.designerName || userId;

    if (!artWork.reminders) {
      artWork.reminders = [];
    }

    let remToUpdate = artWork.reminders.find(r => r.reminderNumber === num && (r.versionNumber === currentVer || !r.versionNumber));
    if (!remToUpdate) {
      artWork.reminders.push({
        reminderNumber: num,
        versionNumber: currentVer,
        status: 'Sent',
        sentAt: now,
        sentBy: userId,
        designerName: designerToUse,
        actualDesignerName: designerToUse,
        recipients: sentRecipients,
      });
    } else {
      remToUpdate.status = 'Sent';
      remToUpdate.versionNumber = currentVer;
      remToUpdate.sentAt = now;
      remToUpdate.sentBy = userId;
      remToUpdate.designerName = designerToUse;
      remToUpdate.actualDesignerName = designerToUse;
      remToUpdate.recipients = sentRecipients;
    }

    if (!artWork.reminderLogs) {
      artWork.reminderLogs = [];
    }
    artWork.reminderLogs.push({
      reminderNumber: num,
      versionNumber: currentVer,
      sentAt: now,
      sentBy: userId,
      designerName: designerToUse,
      actualDesignerName: designerToUse,
      recipients: sentRecipients,
    });

    artWork.markModified('reminders');
    artWork.markModified('reminderLogs');
    artWork.updatedBy = userId;
    await artWork.save();

    const updatedArtWork = await ArtWork.findById(id).populate([
      'orderMode', 'client', 'product', 'category', 'paperType',
      'sendForApproval.designerName', 'versions.designerName',
      'reminders.sentBy', 'reminders.designerName', 'reminders.actualDesignerName',
      'reminderLogs.sentBy', 'reminderLogs.designerName', 'reminderLogs.actualDesignerName',
      'createdBy', 'updatedBy'
    ]);

    return {
      success: true,
      message: `Reminder ${num} sent successfully`,
      data: updatedArtWork
    };
  }

  /**
   * Sync Google Drive links without sending email
   * @param {string} id - Art work ID
   * @param {string|string[]} googleDriveLinks - The links to sync
   * @returns {Promise<Object>} Status message
   */
  async syncLinks(id, googleDriveLinks) {
    const artWork = await ArtWork.findById(id);
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    let linksArray = Array.isArray(googleDriveLinks) ? googleDriveLinks : [googleDriveLinks];
    const mainLink = linksArray[0];

    // If it's a folder link, try to expand it with SMART FILTERING
    if (linksArray.length === 1 && linksArray[0].includes('/folders/')) {
      const filteredLinks = await googleDriveService.getVersionFiles(linksArray[0], artWork.currentVersion || 1);
      if (filteredLinks.length > 0) {
        linksArray = filteredLinks;
      } else {
        const expandedLinks = await this.getFileIdsFromFolder(linksArray[0], artWork.currentVersion || 1);
        if (expandedLinks.length > 0) {
          linksArray = expandedLinks;
        }
      }
    }

    // Update the links in the ArtWork
    artWork.sendForApproval = artWork.sendForApproval || {};
    artWork.sendForApproval.googleDriveLink = mainLink;
    artWork.sendForApproval.googleDriveLinks = linksArray;
    artWork.sendForApproval.status = 'yes';
    artWork.sendForApproval.date = new Date();

    // Clear local artworkImage to ensure only Drive links are used for this version
    artWork.artworkImage = "";

    // CHANGED: Set skipAudit to true to prevent separate audit logs for sync links actions
    artWork.skipAudit = true;
    await artWork.save();

    return {
      success: true,
      message: 'Links synced successfully',
      count: linksArray.length,
      links: linksArray
    };
  }

  /**
   * Mark ArtWork notification as read
   * @param {string} id - ArtWork ID
   * @returns {Promise<Object>} Updated ArtWork
   */
  async markNotificationAsRead(id) {
    const artWork = await ArtWork.findById(id);
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }
    artWork.notificationStatus = 'Read';
    // CHANGED: Set skipAudit to true to prevent separate audit logs for internal notification reads
    artWork.skipAudit = true;
    await artWork.save();
    return artWork;
  }
  /**
   * Sync related records (JobSheetPreparation, Process Approvals) when ArtWork changes
   */
  async _syncRelatedRecords(updatedArtWork, oldArtWorkNumber) {
    try {
      const mongoose = require('mongoose');
      const newArtWorkNumber = updatedArtWork.artWorkNumber || '';

      const JobSheetPreparation = mongoose.models.JobSheetPreparation;
      let updatedJobSheetIds = [];

      if (JobSheetPreparation) {
        // Find which job sheets will be updated
        const jobSheets = await JobSheetPreparation.find({ 'artWorkDetails.artWorkId': updatedArtWork._id }, '_id').lean();
        updatedJobSheetIds = jobSheets.map(js => js._id);

        await JobSheetPreparation.updateMany(
          { 'artWorkDetails.artWorkId': updatedArtWork._id },
          {
            $set: {
              'artWorkDetails.$[elem].artWorkNo': newArtWorkNumber,
              'artWorkDetails.$[elem].artWorkNumber': newArtWorkNumber,
            }
          },
          {
            arrayFilters: [{ 'elem.artWorkId': updatedArtWork._id }]
          }
        );
      }

      const JobCardGenerate = mongoose.models.JobCardGenerate;
      if (JobCardGenerate && updatedJobSheetIds.length > 0 && oldArtWorkNumber) {
        await JobCardGenerate.updateMany(
          {
            jobCardNo: { $in: updatedJobSheetIds },
            'artWorkDetails.artWorkNo': oldArtWorkNumber
          },
          {
            $set: {
              'artWorkDetails.$[elem].artWorkNo': newArtWorkNumber
            }
          },
          {
            arrayFilters: [{ 'elem.artWorkNo': oldArtWorkNumber }]
          }
        );
      }

      logger.info('Synced related records for ArtWork update', {
        artWorkId: updatedArtWork._id,
        oldNumber: oldArtWorkNumber,
        newNumber: newArtWorkNumber,
        updatedJobSheets: updatedJobSheetIds.length
      });
    } catch (error) {
      logger.error('Failed to sync related records for ArtWork update', {
        artWorkId: updatedArtWork._id,
        error: error.message
      });
    }
  }

  /**
   * Generates a simple HTML page containing all annotated images for a specific version.
   */
  async getFeedbackImagesHtml(id, versionStr) {
    const artWork = await ArtWork.findById(id).populate('product').lean();
    if (!artWork) {
      return `<html><body style="font-family: sans-serif; text-align: center; padding: 50px;"><h2>Artwork not found.</h2></body></html>`;
    }

    const versionNumber = parseInt(versionStr, 10);
    const versionEntry = artWork.versions.find(v => v.versionNumber === versionNumber);
    if (!versionEntry) {
      return `<html><body style="font-family: sans-serif; text-align: center; padding: 50px;"><h2>Version not found.</h2></body></html>`;
    }

    let links = [];
    const annotationDriveLinks = versionEntry.clientAnnotations || [];
    const annotationPublicLinks = versionEntry.clientAnnotationsPublicUrl || [];
    const annotatedLinks = annotationPublicLinks.filter(Boolean).length > 0
      ? annotationPublicLinks.filter(Boolean)
      : annotationDriveLinks.filter(Boolean);

    let showingAnnotated = true;
    if (annotatedLinks.length > 0) {
      links = annotatedLinks;
    } else {
      showingAnnotated = false;
      // Fallback: If no client drawings exist, show the original artwork images
      const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:3004';
      const backendUrl = getBackendPublicUrl(baseUrl);

      if (versionEntry.artworkPages && versionEntry.artworkPages.length > 0) {
        links = versionEntry.artworkPages.map(page => `${backendUrl}/proxy-image?url=${encodeURIComponent(`${backendUrl.replace('/api/public', '')}/uploads/${page.imageUrl}`)}`);
      } else if (versionEntry.googleDriveLinks && versionEntry.googleDriveLinks.length > 0) {
        links = versionEntry.googleDriveLinks.map(link => {
          let fileId = null;
          const patterns = [/\/file\/d\/([a-zA-Z0-9_-]+)/i, /id=([a-zA-Z0-9_-]+)/i, /\/open\?id=([a-zA-Z0-9_-]+)/i, /\/d\/([a-zA-Z0-9_-]+)/i];
          for (let p of patterns) {
            const m = link.match(p);
            if (m && m[1]) {
              fileId = m[1];
              break;
            }
          }
          if (fileId) {
            return `${backendUrl}/proxy-image?url=${encodeURIComponent(`https://drive.google.com/thumbnail?id=${fileId}&sz=s2560`)}`;
          }
          return link;
        });
      } else if (versionEntry.artworkImage) {
        links = [`${backendUrl}/proxy-image?url=${encodeURIComponent(`${backendUrl.replace('/api/public', '')}/uploads/${versionEntry.artworkImage}`)}`];
      }
    }

    if (links.length === 0) {
      return `<html><body style="font-family: sans-serif; text-align: center; padding: 50px;"><h2>No images found for this feedback.</h2></body></html>`;
    }

    const imagesHtml = links.map((link, idx) => `
      <div style="margin-bottom: 40px; text-align: center;">
        <h3 style="color: #4b5563; margin-bottom: 15px; font-size: 18px;">Page ${idx + 1}</h3>
        <img src="${link}" style="max-width: 100%; border: 2px solid #e5e7eb; border-radius: 8px; box-shadow: 0 4px 6px rgba(0,0,0,0.1);" alt="Annotated Image ${idx + 1}" />
      </div>
    `).join('');

    return `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Client Feedback - Version ${versionNumber}</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <style>
          body { font-family: system-ui, -apple-system, sans-serif; background-color: #f3f4f6; margin: 0; padding: 20px; }
          .container { max-width: 1000px; margin: 0 auto; background: white; padding: 30px; border-radius: 12px; box-shadow: 0 10px 15px -3px rgba(0,0,0,0.1); }
          .header { text-align: center; border-bottom: 2px solid #e5e7eb; padding-bottom: 20px; margin-bottom: 30px; }
          .header h1 { color: #1e3a8a; margin: 0 0 10px 0; font-size: 24px; }
          .badge { display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>${showingAnnotated ? 'Client Feedback Drawings' : 'Client Feedback Details'}</h1>
            <div class="badge">VERSION ${versionNumber}</div>
            <p style="margin-top: 10px; color: #6b7280;">${[artWork.artWorkNumber || artWork.designCode || '', artWork.productName || artWork.product?.productName || ''].filter(Boolean).join(' - ')}</p>
          </div>
          <div class="images">
            ${imagesHtml}
          </div>
        </div>
      </body>
      </html>
    `;
  }

  /**
   * Optimized endpoint for Job Sheet Preparation "Select Artwork Batches" modal.
   * Server-side filters, population, pagination, and pending-qty computation.
   * Returns 30 records per page (configurable) — sub-second response.
   *
   * @param {Object} query Express req.query
   * @returns {Promise<{ data: Array, pagination: Object }>}
   */
  async getBatchesForJobSheet(query = {}) {
    // Ensure all referenced models are registered in Mongoose to prevent MissingSchemaErrors
    try { require('../../../../core/models'); } catch (_) {}
    try { require('../../../master/models'); } catch (_) {}

    const { STATUS } = require('../../../core/config/constants');
    const { parsePagination, buildPaginationResponse } = require('../../../core/utils/pagination');
    const mongoose = require('mongoose');
    const ObjectId = mongoose.Types.ObjectId;

    const { page, limit: rawLimit, skip } = parsePagination(query);
    const limit = Math.min(Number(rawLimit) || 10, 100);
    const cacheKey = JSON.stringify(query);
    const cached = jobSheetBatchCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    if (cached) jobSheetBatchCache.delete(cacheKey);

    const normalizeId = (id) => {
      if (!id) return null;
      if (typeof id === 'object' && id._id) return String(id._id);
      return String(id);
    };

    const parseArrayParam = (raw) => {
      if (!raw) return [];
      try {
        if (Array.isArray(raw)) return raw;
        if (typeof raw === 'string') {
          try { return JSON.parse(raw); } catch (_) {}
          return raw.split(',').map(s => s.trim()).filter(Boolean);
        }
      } catch (_) {}
      return [];
    };

    const categoryIds = parseArrayParam(query.categoryIds);
    const paperTypeIds = parseArrayParam(query.paperTypeIds);
    const selectedArtworkIds = parseArrayParam(query.selectedArtworkIds);
    const searchTerm = String(query.search || '').trim();

    // Keep pagination counts aligned with the modal, which only displays active artwork.
    const baseQuery = { status: STATUS.ACTIVE };
    if (categoryIds.length) {
      const catOids = categoryIds.map(id => new ObjectId(normalizeId(id))).filter(Boolean);
      if (catOids.length) baseQuery.category = { $in: catOids };
    }
    if (paperTypeIds.length) {
      const ptOids = paperTypeIds.map(id => new ObjectId(normalizeId(id))).filter(Boolean);
      if (ptOids.length) baseQuery.paperType = { $in: ptOids };
    }

    const searchFields = [
      'artWorkNo', 'sobNo', 'poNo', 'artWorkNumber', 'clientArtWorkNumber',
      'salesOrderBookingId', 'client', 'product'
    ];

    const resolveRefModel = (schemaPath) => {
      try {
        const schemaPathVal = ArtWork.schema.path(schemaPath);
        if (!schemaPathVal) return null;
        const ref = schemaPathVal.options?.ref || schemaPathVal.caster?.options?.ref;
        if (ref && typeof ref === 'string' && mongoose.models[ref]) return mongoose.models[ref];
      } catch (_) {}
      return null;
    };

    const escapeRegex = (s) => String(s).replace(/[-\/\\^$*+?.()|[\]{}]/g, '\\$&');

    if (searchTerm) {
      const directSearches = [];
      const nestedIdQueries = [];
      const needle = searchTerm;

      for (const f of ['artWorkNo', 'sobNo', 'poNo', 'artWorkNumber', 'clientArtWorkNumber']) {
        directSearches.push({ [f]: { $regex: escapeRegex(needle), $options: 'i' } });
      }

      for (const [firstPart, nestedField, labelField] of [
        ['client', 'clientName', 'clientName'],
        ['product', 'productName', 'productName'],
      ]) {
        const model = resolveRefModel(firstPart);
        if (model) {
          try {
            const refDocs = await model
              .find({ [nestedField]: { $regex: escapeRegex(needle), $options: 'i' } })
              .select({ _id: 1 })
              .limit(5000)
              .lean();
            const ids = refDocs.map(d => d._id);
            if (ids.length === 0) {
              nestedIdQueries.push({ [firstPart]: { $in: [] } });
            } else {
              nestedIdQueries.push({ [firstPart]: { $in: ids } });
            }
          } catch (_) {}
        }
      }

      const searchClauses = [...directSearches, ...nestedIdQueries];
      if (searchClauses.length === 1) {
        Object.assign(baseQuery, searchClauses[0]);
      } else if (searchClauses.length > 1) {
        baseQuery.$or = searchClauses;
      }
    }

    const t0 = Date.now();
    const selectedOids = selectedArtworkIds
      .map(id => { try { return new ObjectId(normalizeId(id)); } catch (_) { return null; } })
      .filter(Boolean);

    const finalQuery = selectedOids.length
      ? { $or: [baseQuery, { _id: { $in: selectedOids } }] }
      : baseQuery;

    const lightPopulate = [
      { path: 'product', select: 'productName' },
      { path: 'paperType', select: 'name' },
      { path: 'client', select: 'clientName' },
      { path: 'category', select: 'name' },
      {
        path: 'salesOrderBookingId',
        select: 'sobNo poNo artWorkNumber paperType product client clientName productName gsm frontCoating backCoating frontLamination backLamination foilsFrontSide foilsFrontSideDetails foilsBackSide foilsBackSideDetails spotUvFrontSide spotUvBackSide dieCut emboss pesting backToBackPesting windowPesting cutting folding binding printingFrontSide printingBackSide orderReceivedId',
        populate: [
          { path: 'client', select: 'clientName' },
          { path: 'product', select: 'productName' },
          { path: 'paperType', select: 'name' },
        ]
      },
    ];

    const sort = { updatedAt: -1 };
    const selectProjection = {
      versions: 0,
      sendForApproval: 0,
      correctionInformation: 0,
      plateLogs: 0,
      auditLogs: 0,
    };

    // Step 1: Fetch raw IDs, quantities and batches for all matching artworks (fast, select only needed fields)
    const dataRaw = await ArtWork.find(finalQuery)
      .select({
        _id: 1,
        status: 1,
        totalQuantity: 1,
        orderQuantity: 1,
        batches: 1,
      })
      .sort(sort)
      .lean();

    if (!dataRaw || dataRaw.length === 0) {
      const result = { data: [], pagination: buildPaginationResponse(0, page, limit) };
      jobSheetBatchCache.set(cacheKey, { value: result, expiresAt: Date.now() + JOB_SHEET_BATCH_CACHE_TTL_MS });
      return result;
    }

    const artworkIdsOnPage = dataRaw.map(aw => aw._id);
    const artworkIdStrings = artworkIdsOnPage.map(id => String(id));
    const artworkIdSet = new Set(artworkIdStrings);
    const artworkById = new Map(dataRaw.map((aw) => [String(aw._id), aw]));
    const t1 = Date.now();

    // Step 2: JobSheet lookup for all matching artwork IDs
    const jsAnd = [
      { status: { $nin: [STATUS.DELETED, 3] } },
      {
        $or: [
          { 'artWorkDetails.artWorkId': { $in: artworkIdsOnPage } },
          { artWork: { $in: artworkIdsOnPage } },
        ]
      }
    ];

    if (categoryIds.length) {
      const catOids = categoryIds.map(id => new ObjectId(normalizeId(id))).filter(Boolean);
      if (catOids.length) jsAnd.push({ category: { $in: catOids } });
    }
    if (paperTypeIds.length) {
      const ptOids = paperTypeIds.map(id => new ObjectId(normalizeId(id))).filter(Boolean);
      if (ptOids.length) {
        jsAnd.push({ $or: [{ paperType: { $in: ptOids } }, { paperTypes: { $in: ptOids } }] });
      }
    }

    let relatedJobSheets = [];
    try {
      relatedJobSheets = await JobSheetPreparation.aggregate([
        { $match: { $and: jsAnd } },
        { $unwind: '$artWorkDetails' },
        { $match: { 'artWorkDetails.artWorkId': { $in: artworkIdsOnPage } } },
        {
          $project: {
            _id: 1,
            artWorkDetails: {
              artWorkId: 1,
              artWorkBatches: 1,
              productionQty: 1,
              completedProductionQty: 1,
              pendingQtyManuallyClosed: 1,
            },
          },
        },
      ]);
    } catch (err) {
      logger.warn('getBatchesForJobSheet: JS lookup failed', err);
      relatedJobSheets = [];
    }
    const t2 = Date.now();

    // Step 3: Production index build (all records)
    const normalizeBatchName = (n) => String(n || '').trim().toLowerCase();
    const prodIndex = new Map();
    const closedIndex = new Map();

    const recordProduction = (artId, bName, qty, closed, bId) => {
      const normB = normalizeBatchName(bName);
      const artStr = String(artId);
      const keys = [];
      if (artStr && bId) keys.push(`${artStr}::batchId::${bId}`);
      if (artStr) keys.push(`${artStr}::${normB}`);
      keys.forEach(k => {
        prodIndex.set(k, (prodIndex.get(k) || 0) + qty);
        if (closed) closedIndex.set(k, true);
      });
    };

    const getIndexed = (awId, bName, bId) => {
      const normB = normalizeBatchName(bName);
      const artStr = String(awId);
      const batchIdKey = (artStr && bId) ? `${artStr}::batchId::${bId}` : null;
      if (batchIdKey && prodIndex.has(batchIdKey)) {
        return { produced: prodIndex.get(batchIdKey), closed: closedIndex.get(batchIdKey) || false };
      }
      const idKey = artStr ? `${artStr}::${normB}` : null;
      const produced = (idKey && prodIndex.has(idKey)) ? prodIndex.get(idKey) : 0;
      const closed = (idKey && closedIndex.has(idKey)) ? closedIndex.get(idKey) : false;
      return { produced, closed };
    };

    relatedJobSheets.forEach((js) => {
      const details = Array.isArray(js.artWorkDetails)
        ? js.artWorkDetails
        : (js.artWorkDetails ? [js.artWorkDetails] : []);
      details.forEach((d) => {
        const artId = normalizeId(d.artWorkId);
        if (!artId || !artworkIdSet.has(artId)) return;

        const aw = artworkById.get(artId);
        const liveBatches = aw?.batches || [];
        const usedLiveIndices = new Set();

        if (Array.isArray(d.artWorkBatches) && d.artWorkBatches.length > 0) {
          d.artWorkBatches.forEach((b, bIdx) => {
            const pQty = Math.max(Number(b?.completedProductionQty) || 0, Number(b?.productionQty) || 0);
            let bId = b.batchId || b._id || '';
            if (!bId && liveBatches.length > 0) {
              let bestIdx = liveBatches.findIndex((live, i) =>
                !usedLiveIndices.has(i) &&
                normalizeBatchName(live.batchName) === normalizeBatchName(b.batchName) &&
                Number(live.qty || live.orderQty || 0) === Number(b.orderQty || b.qty || 0)
              );
              if (bestIdx === -1) {
                bestIdx = liveBatches.findIndex((live, i) =>
                  !usedLiveIndices.has(i) &&
                  normalizeBatchName(live.batchName) === normalizeBatchName(b.batchName)
                );
              }
              if (bestIdx !== -1) {
                usedLiveIndices.add(bestIdx);
                bId = liveBatches[bestIdx]._id || liveBatches[bestIdx].batchId || '';
              }
            }
            if (!bId) bId = String(bIdx);
            recordProduction(artId, b.batchName, pQty, !!b.pendingQtyManuallyClosed, bId);
          });
        } else {
          const pQty = Math.max(Number(d?.completedProductionQty) || 0, Number(d?.productionQty) || 0);
          recordProduction(artId, '', pQty, !!d?.pendingQtyManuallyClosed, '');
        }
      });
    });

    const resolveArtworkTotalQty = (aw) => {
      const direct = Number(aw?.totalQuantity) || Number(aw?.orderQuantity) || 
        Number(aw?.salesOrderBookingId?.totalQuantity) || 0;
      if (direct > 0) return direct;
      if (Array.isArray(aw?.batches) && aw.batches.length > 0) {
        const sum = aw.batches.reduce((s, b) => s + (Number(b?.qty || b?.orderQty || b?.orderQuantity) || 0), 0);
        if (sum > 0) return sum;
      }
      return 0;
    };

    // Step 4: Enrich all records with pendingQty in memory (so we can filter them)
    const enrichedData = dataRaw.map((aw) => {
      const awId = aw._id;
      const totalQty = resolveArtworkTotalQty(aw);
      const artResult = getIndexed(awId, '', '');
      const pendingQty = artResult.closed ? 0 : Math.max(0, totalQty - artResult.produced);

      const producedTracker = new Map();
      const enrichedBatches = (Array.isArray(aw.batches) ? aw.batches : []).map((b, idx) => {
        const originalQty = Number(b.qty || b.orderQty || b.orderQuantity || 0);
        const normB = normalizeBatchName(b.batchName);
        const bId = b.batchId || b._id || String(idx);
        const rawResult = getIndexed(awId, b.batchName, bId);
        let bResult;
        if (normB === '__default__' && bId) {
          bResult = rawResult;
        } else {
          bResult = producedTracker.get(normB);
          if (!bResult) {
            bResult = rawResult;
            producedTracker.set(normB, bResult);
          }
        }
        const allocated = Math.min(originalQty, bResult.produced);
        bResult.produced -= allocated;
        return {
          ...b,
          _id: b._id || bId,
          batchId: bId,
          calculatedPendingQty: bResult.closed ? 0 : Math.max(0, originalQty - allocated),
        };
      });

      return {
        ...aw,
        batches: enrichedBatches,
        calculatedPendingQty: pendingQty,
      };
    });

    // Step 5: Filter out records with pending qty <= 0 (unless they are selected artwork IDs)
    const selectedIdSet = new Set(selectedArtworkIds.map(normalizeId).filter(Boolean));
    const pendingData = enrichedData.filter((aw) => {
      const hasPendingBatch = Array.isArray(aw.batches) && aw.batches.some((batch) =>
        Number(batch.calculatedPendingQty) > 0
      );
      const hasPendingArtwork = !Array.isArray(aw.batches) || aw.batches.length === 0
        ? Number(aw.calculatedPendingQty) > 0
        : hasPendingBatch;
      return hasPendingArtwork || selectedIdSet.has(String(aw._id));
    });

    if (selectedIdSet.size > 0) {
      pendingData.sort((a, b) => {
        const aSel = selectedIdSet.has(String(a._id)) ? 1 : 0;
        const bSel = selectedIdSet.has(String(b._id)) ? 1 : 0;
        return bSel - aSel;
      });
    }

    const total = pendingData.length;
    const paginatedPendingData = pendingData.slice(skip, skip + limit);
    const pageIds = paginatedPendingData.map((aw) => aw._id);
    const pageIdOrder = new Map(pageIds.map((id, i) => [String(id), i]));
    const t3 = Date.now();

    // Step 6: Fully populate ONLY the records for the current page
    const pageDataRaw = pageIds.length
      ? await ArtWork.find({ _id: { $in: pageIds } })
        .select(selectProjection)
        .populate(lightPopulate)
        .lean()
      : [];

    pageDataRaw.sort((a, b) => (pageIdOrder.get(String(a._id)) ?? 0) - (pageIdOrder.get(String(b._id)) ?? 0));

    const pendingById = new Map(
      paginatedPendingData.map((aw) => [String(aw._id), aw])
    );
    const paginatedData = pageDataRaw.map((aw) => ({
      ...aw,
      batches: pendingById.get(String(aw._id))?.batches || [],
      calculatedPendingQty: pendingById.get(String(aw._id))?.calculatedPendingQty || 0,
    }));
    const t4 = Date.now();

    logger.info(`getBatchesForJobSheet (filtered): total=${total} page=${paginatedData.length} | dataRaw:${t1 - t0}ms jsLookup:${t2 - t1}ms enrich:${t3 - t2}ms populate:${t4 - t3}ms | TOTAL=${t4 - t0}ms`);

    const result = {
      data: paginatedData,
      pagination: buildPaginationResponse(total, page, limit),
    };
    jobSheetBatchCache.set(cacheKey, {
      value: result,
      expiresAt: Date.now() + JOB_SHEET_BATCH_CACHE_TTL_MS,
    });
    return result;
  }

  /**
   * Cancel approval of an artwork (Admin / Super Admin)
   * Supports:
   * 1. Approved -> Approval Pending
   * 2. Approval Pending -> Pending
   * Reverts status and logs the cancellation details
   * @param {string} id - ArtWork ID
   * @param {Object} payload - { reasons, otherReason }
   * @param {string} userId - ID of the cancelling user
   * @returns {Promise<Object>} Updated ArtWork document
   */
  async cancelApproval(id, { reasons, reason, otherReason } = {}, userId) {
    const artWork = await ArtWork.findById(id);
    if (!artWork) {
      throw ApiError.notFound('Artwork not found');
    }

    const currentStatus = (artWork.artWorkStatus || '').toLowerCase().trim();
    const isApprovalPending = ['approval_pending', 'approval pending'].includes(currentStatus);
    const isApproved = ['approved'].includes(currentStatus);

    if (!isApproved && !isApprovalPending) {
      throw ApiError.badRequest('Only approved or approval pending artworks can be cancelled');
    }

    const rawReasons = reasons || reason;
    const reasonsList = Array.isArray(rawReasons) ? rawReasons : (rawReasons ? [rawReasons] : []);
    const isOrderCancel = reasonsList.some((r) => String(r).toLowerCase().trim() === 'order cancel');

    let previousStatus = isApprovalPending ? 'approval_pending' : 'approved';
    let newStatus = '';

    let latestVersionNumber = artWork.currentVersion;
    if (artWork.versions && artWork.versions.length > 0) {
      const latestVer = artWork.versions[artWork.versions.length - 1];
      latestVersionNumber = latestVer.versionNumber || latestVersionNumber;
    }

    if (isOrderCancel) {
      newStatus = previousStatus;
      artWork.status = 3; // 3 = CANCELLED -> moves only to Cancelled Records in Reports (NOT Deleted Records: status 2)
      artWork.cancelReason = 'Order Cancel';
      artWork.artWorkStatus = previousStatus; // Preserve original artwork status (Approved or Approval Pending)
      artWork.isApprovalCancelled = false;
      artWork.markModified('status');
      artWork.markModified('cancelReason');
      artWork.markModified('artWorkStatus');
      artWork.markModified('isApprovalCancelled');
    } else {
      if (isApprovalPending) {
        newStatus = 'pending';
        artWork.isApprovalCancelled = false;
        artWork.artWorkStatus = 'pending';
        artWork.markModified('isApprovalCancelled');
        artWork.markModified('artWorkStatus');
        if (artWork.sendForApproval) {
          artWork.sendForApproval.status = 'no';
          artWork.sendForApproval.date = null;
          artWork.markModified('sendForApproval');
        }
      } else {
        newStatus = 'approval_pending';
        artWork.isApprovalCancelled = true;
        artWork.artWorkStatus = 'approval_pending';
        artWork.markModified('isApprovalCancelled');
        artWork.markModified('artWorkStatus');

        if (artWork.correctionInformation) {
          artWork.correctionInformation.markAsFinalRevision = false;
          artWork.markModified('correctionInformation');
        }
        // DO NOT wipe out or remove any version decision!
        // Keep 'Approved' decision and notes so Version History row remains 100% visible.
        if (artWork.versions && artWork.versions.length > 0) {
          artWork.versions.forEach((v) => {
            if (v.decisionAt && (v.clientDecision === 'Pending' || !v.clientDecision)) {
              v.clientDecision = 'Approved';
            }
          });
          artWork.markModified('versions');
        }
        if (artWork.sendForApproval) {
          artWork.sendForApproval.status = 'no';
          artWork.sendForApproval.date = null;
          artWork.markModified('sendForApproval');
        }
        artWork.reminders = [1, 2, 3, 4, 5].map(n => ({
          reminderNumber: n,
          versionNumber: artWork.currentVersion || 1,
          status: 'Pending',
          sentAt: null,
          sentBy: null,
          recipients: []
        }));
        artWork.markModified('reminders');
      }
    }

    if (userId) {
      artWork.updatedBy = userId;
    }

    if (!artWork.cancellationLogs) {
      artWork.cancellationLogs = [];
    }

    const logEntry = {
      cancelledBy: userId || null,
      cancelledAt: new Date(),
      reasons: reasonsList,
      otherReason: reasonsList.includes('Other') ? (otherReason || '').trim() : '',
      previousStatus: previousStatus,
      newStatus: newStatus,
      versionNumber: latestVersionNumber || 1,
    };

    artWork.cancellationLogs.push(logEntry);
    artWork.markModified('cancellationLogs');

    if (!isOrderCancel) {
      syncArtWorkStatus(artWork);
    }

    await artWork.save();

    return await ArtWork.findById(id).populate(this.defaultPopulate);
  }

}

module.exports = new ArtWorkService();
