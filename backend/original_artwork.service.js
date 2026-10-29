const axios = require('axios');
const crypto = require('crypto');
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
const emailService = require('../../../utils/emailService');
const googleDriveService = require('../../../utils/googleDrive');
const notificationService = require('../../notification/services/notification.service');

function generateChildThreadIndex(parentIndex) {
  if (!parentIndex) return null;
  const childBlock = crypto.randomBytes(5).toString('base64');
  return parentIndex + childBlock;
}

class ArtWorkService extends BaseService {
  constructor() {
    super(ArtWork, 'ArtWork', {
      searchFields: ['artWorkNo', 'sobNo', 'poNo', 'artWorkNumber', 'clientArtWorkNumber'],
      defaultPopulate: [
        'orderMode',
        'client',
        'product',
        'category',
        'paperType',
        {
          path: 'salesOrderBookingId',
          populate: [
            { path: 'frontCoating' },
            { path: 'backCoating' },
            { path: 'printingFrontSide.pantoneInkCodes' },
            { path: 'printingBackSide.pantoneInkCodes' }
          ]
        },
        'sendForApproval.designerName',
        'versions.designerName',
        'correctionInformation.information.designerName',
        'correctionInformation.receivedDesinerName',
        'createdBy',
        'updatedBy',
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

    const publicExplicit = explicitCandidates.find((value) => !this._isLocalhostUrl(value));
    if (publicExplicit) return publicExplicit;

    const requestProto = context.forwardedProto || context.protocol || 'https';
    const requestHost = context.forwardedHost || context.host;
    const requestBase = requestHost ? this._normalizeBaseUrl(`${requestProto}://${requestHost}`) : '';
    if (requestBase && !this._isLocalhostUrl(requestBase)) return requestBase;

    const originApiBase = this._deriveApiBaseFromOrigin(context.publicOrigin);
    if (originApiBase) return originApiBase;

    const localEnvCandidates = [
      process.env.VITE_SERVER_URL,
      process.env.VITE_PHOTO_URL,
      process.env.FRONTEND_URL,
      process.env.frontend_url,
    ].map((value) => this._normalizeBaseUrl(value)).filter(Boolean);
    const publicLocalEnv = localEnvCandidates.find((value) => !this._isLocalhostUrl(value));
    if (publicLocalEnv) return publicLocalEnv;

    return this._defaultPublicApiBaseUrl();
  }

  _buildPublicAssetUrl(pathOrUrl, context = {}) {
    if (!pathOrUrl) return '';
    if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
    return `${this._getPublicApiBaseUrl(context)}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;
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

    const artWork = await ArtWork.create(artWorkData);

    logger.info('ArtWork created', {
      id: artWork._id,
      artWorkNo: artWork.artWorkNo,
      userId,
    });

    return artWork;
  }

  /**
   * Update ArtWork
   * @param {string} id - ArtWork ID
   * @param {Object} data - Update data
   * @param {string} userId - Updating user's ID
   * @returns {Promise<Object>}
   */
  async update(id, data, userId = null) {
    const existingArtWork = await ArtWork.findById(id).populate('salesOrderBookingId');
    if (!existingArtWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    // Validate uniqueness of artWorkNumber in the ArtWork collection itself
    if (data.artWorkNumber !== undefined) {
      if (data.artWorkNumber && data.artWorkNumber.trim() !== '') {
        const existing = await ArtWork.findOne({
          artWorkNumber: data.artWorkNumber.trim(),
          _id: { $ne: id },
          status: { $ne: STATUS.DELETED },
        });

        if (existing) {
          throw ApiError.badRequest(`Art Work Number "${data.artWorkNumber}" already exists`);
        }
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

    // Check if we need to increment version (if it was correction_required)
    if (existingArtWork.artWorkStatus === 'correction_required') {
      updateData.currentVersion = (existingArtWork.currentVersion || 1) + 1;
      updateData.artWorkStatus = 'pending';
      logger.info('Incrementing ArtWork version', {
        artWorkId: id,
        oldVersion: existingArtWork.currentVersion,
        newVersion: updateData.currentVersion,
      });
    }

    const updatedArtWork = await ArtWork.findByIdAndUpdate(
      id,
      updateData,
      { new: true, runValidators: true }
    );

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
    await artWork.save();
    return artWork;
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
    const artWork = await ArtWork.findById(id);
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    const artWorkId = artWork._id;
    const artWorkNo = artWork.artWorkNo;
    const productId = artWork.product?.toString();
    const salesOrderBookingId = artWork.salesOrderBookingId;

    // 1. Soft delete the ArtWork
    const query = ArtWork.findByIdAndUpdate(
      id,
      {
        status: STATUS.DELETED,
        updatedBy: userId,
      },
      { new: true }
    );
    query._context = { reason, userId };
    const deletedArtWork = await query;

    // 2. Revert SalesOrderBooking status to "pending" but do not clear artWorkNumber
    if (salesOrderBookingId) {
      const sob = await SalesOrderBooking.findByIdAndUpdate(salesOrderBookingId, {
        $set: { salesOrderBookingStatus: 'pending' }
      });

      logger.info('SalesOrderBooking status reverted to pending', {
        salesOrderBookingId,
        reason: 'ArtWork deleted',
      });
    }

    // 3. Soft-delete associated Foils and Emboss records
    await this._softDeleteFoilsAndEmboss(artWorkId);

    // 4. Cleanup Job Sheets
    await this._cleanupJobSheets(artWorkId, artWorkNo, productId);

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
   * Soft-delete associated Foils and Emboss records
   * @private
   */
  async _softDeleteFoilsAndEmboss(artWorkId) {
    const foilsResult = await Foils.updateMany(
      { artWorkId },
      { status: STATUS.DELETED }
    );

    const embossResult = await Emboss.updateMany(
      { artWorkId },
      { status: STATUS.DELETED }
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
  async _cleanupJobSheets(artWorkId, artWorkNo, productId) {
    // Find all active Job Sheets containing this artwork
    const jobSheets = await JobSheetPreparation.find({
      artWork: artWorkId,
      status: { $ne: STATUS.DELETED },
    });

    logger.debug('Found Job Sheets to cleanup', {
      artWorkId,
      count: jobSheets.length,
    });

    for (const js of jobSheets) {
      try {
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
          await this._cascadeDeleteJobSheetRecords(js._id);
        } else {
          // Case B: Job Sheet still has other artworks - cleanup Job Cards
          logger.debug('ArtWork removed from Job Sheet', {
            jobSheetId: js._id,
            originalCount,
            newCount,
          });

          await this._cleanupJobCards(js._id, artWorkNo, productId);
        }

        await js.save();
      } catch (jsError) {
        logger.error('Error processing Job Sheet during ArtWork deletion', {
          jobSheetId: js._id,
          artWorkId,
          error: jsError.message,
        });
      }
    }
  }

  /**
   * Cascade delete Job Sheet related records
   * @private
   */
  async _cascadeDeleteJobSheetRecords(jobSheetId) {
    const filter = { jobCardNo: jobSheetId };

    const [jobCards, dieDrawings, printingPlates, coatingPlates] = await Promise.all([
      JobCardGenerate.updateMany(filter, { status: STATUS.DELETED }),
      DieDrawing.updateMany(filter, { status: STATUS.DELETED }),
      PrintingPlate.updateMany(filter, { status: STATUS.DELETED }),
      CoatingPlate.updateMany(filter, { status: STATUS.DELETED }),
    ]);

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
  async _cleanupJobCards(jobSheetId, artWorkNo, productId) {
    const linkedJobCards = await JobCardGenerate.find({
      jobCardNo: jobSheetId,
      status: { $ne: STATUS.DELETED },
    });

    for (const jc of linkedJobCards) {
      if (jc.artWorkDetails && jc.artWorkDetails.length > 0) {
        jc.artWorkDetails = jc.artWorkDetails.filter((detail) => {
          const sameNo = detail.artWorkNo === artWorkNo;
          const sameProd = detail.productId?.toString() === productId;
          return !(sameNo && sameProd);
        });
        await jc.save();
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
      publicOrigin,
      forwardedHost,
      forwardedProto,
      host,
      protocol,
    } = feedback;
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

    // Find if there's already an entry for the current version
    let versionEntry = artWork.versions.find(v => v.versionNumber === artWork.currentVersion);

    if (!versionEntry) {
      // Create version entry if it doesn't exist (e.g. legacy data)
      versionEntry = {
        versionNumber: artWork.currentVersion || 1,
        artworkImage: artWork.artworkImage,
        googleDriveLink: artWork.sendForApproval?.googleDriveLink,
        googleDriveLinks: artWork.sendForApproval?.googleDriveLinks || [], // FIX: Added multiple links
        designerName: artWork.sendForApproval?.designerName,
        sentAt: artWork.sendForApproval?.date || new Date(),
        clientDecision: 'Pending'
      };
      artWork.versions.push(versionEntry);
      // Re-find to get the reference
      versionEntry = artWork.versions[artWork.versions.length - 1];
    }

    // Update feedback
    versionEntry.clientDecision = decision;
    versionEntry.clientNotes = notes;
    versionEntry.clientAnnotations = annotations;
    versionEntry.clientAttachments = clientAttachments || [];
    versionEntry.clientName = clientName || '';
    versionEntry.decisionAt = exactActionTime ? new Date(exactActionTime) : new Date();

    const feedbackDir = path.join(__dirname, '../../../uploads/production/artwork-feedback');
    if (!fs.existsSync(feedbackDir)) {
      fs.mkdirSync(feedbackDir, { recursive: true });
    }

    let annotationDriveLinks = [];
    let annotationPublicLinks = [];

    // Save processed images (base64) to files
    if (annotatedImages && Array.isArray(annotatedImages)) {
      const savedPaths = [];
      const driveFolder = artWork.sendForApproval?.googleDriveLink;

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
    } else {
      annotationDriveLinks = [];
      annotationPublicLinks = [];
    }

    // Update main artwork status and handle version increment
    if (decision === 'Approve') {
      artWork.artWorkStatus = 'approved';
      artWork.notificationStatus = 'Unread';
      await notificationService.createNotification({
        artWorkId: id,
        type: 'Approved',
        message: 'Artwork has been approved by the client.',
        createdBy: clientName || artWork.client?.clientName || 'Client',
        recipientUserId: null,
      });
    } else if (decision === 'Need Correction' || decision === 'Reject') {
      artWork.artWorkStatus = decision === 'Reject' ? 'rejected' : 'correction_required';
      artWork.notificationStatus = 'Unread';
      await notificationService.createNotification({
        artWorkId: id,
        type: decision === 'Reject' ? 'Rejected' : 'Correction Required',
        message: decision === 'Reject' ? 'Artwork has been rejected by client.' : 'Artwork requires correction.',
        createdBy: clientName || artWork.client?.clientName || 'Client',
        recipientUserId: null,
      });

      // Clear the Drive links in the admin "sendForApproval" object so the text box is empty for the next version
      if (artWork.sendForApproval) {
        artWork.sendForApproval.googleDriveLink = "";
        artWork.sendForApproval.googleDriveLinks = [];
        artWork.sendForApproval.status = 'pending'; // Reset for next send
      }
    }

    await artWork.save();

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
      const adminEmail = process.env.ADMIN_EMAIL || process.env.SMTP_USER || '';

      const baseUrl = process.env.FRONTEND_URL || process.env.frontend_url || 'http://localhost:3004';
      const adminLink = `${baseUrl}/admin/production/artwork/update/${artWork._id}`;

      let statusColor = decision === 'Approve' ? '#1BC5BD' : (decision === 'Reject' ? '#F64E60' : '#FFA800');

      const productName = artWork.product?.productName || artWork.productName || artWork.artWorkNumber || artWork.artWorkNo || 'Artwork';
      // Use 'Re: Artwork Approval Required' so it threads with the original email sent to the client
      const subject = `Re: Artwork Approval Required - ${productName}`;
      const annotationEmailLinks = annotationPublicLinks.length > 0 ? annotationPublicLinks : annotationDriveLinks;
      logger.info('Artwork feedback email annotation links', {
        artWorkId: artWork._id,
        version: artWork.currentVersion,
        annotationEmailLinks,
      });
      const html = `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px; background-color: #ffffff;">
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
                <p style="margin: 0 0 10px 0; font-weight: bold; color: #374151;">Client's Drawings (Click to view):</p>
                <ul style="margin: 0; padding-left: 20px;">
                  ${annotationEmailLinks.map((annotationLink, idx) => {
        return `<li style="margin-bottom: 5px;"><a href="${annotationLink}" style="color: #1e3a8a; text-decoration: underline; font-weight: 500;">View Annotated Image ${idx + 1}</a></li>`;
      }).join('')}
                </ul>
              </div>
            ` : ''}

            ${versionEntry.clientName ? `
              <div style="margin-top: 15px; padding-top: 15px; border-top: 1px solid #e5e7eb;">
                <p style="margin: 0 0 10px 0; font-weight: bold; color: #374151;">Authorized Signature:</p>
                <p style="margin: 5px 0 0 0; font-size: 16px; color: #1e3a8a; font-family: serif; font-style: italic;">${versionEntry.clientName}</p>
              </div>
            ` : ''}
          </div>
        </div>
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
      const recipients = [adminEmail];

      const internalThreadMessageId = artWork.sendForApproval?.internalThreadMessageId || artWork.sendForApproval?.threadMessageId;
      const internalThreadIndex = artWork.sendForApproval?.internalThreadIndex;
      await emailService.sendEmail({
        email: recipients.join(','),
        subject,
        html,

        ...(!isThreadBaseIdGenerated && internalThreadMessageId ? {
          inReplyTo: internalThreadMessageId,
          references: internalThreadMessageId
        } : {
          messageId: internalThreadMessageId || threadMessageId
        }),
        headers: {
          ...(internalThreadIndex && { 'Thread-Index': internalThreadIndex })
        }
      });
      logger.info(`Feedback notification email sent to internal team (${recipients.join(',')}) for artwork ${artWork._id}`);

      if (clientEmail) {
        const clientHtml = `
          <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px; background-color: #ffffff;">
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
              </div>
            ` : ''}

            <p>Our team will process your feedback shortly.</p>
            <br>
            <p>Best regards,</p>
            <p><strong>ParthOffset Team</strong></p>
          </div>
        `;



        const clientThreadIndex = artWork.sendForApproval?.clientThreadIndex;
        await emailService.sendEmail({
          email: clientEmail,
          subject: subject,
          html: clientHtml,

          ...(threadMessageId && {
            inReplyTo: threadMessageId,
            references: threadMessageId
          }),
          headers: {
            ...(clientThreadIndex && { 'Thread-Index': generateChildThreadIndex(clientThreadIndex) })
          }
        });
        logger.info(`Feedback confirmation email sent to client (${clientEmail}) for artwork ${artWork._id}`);
      }

    } catch (emailErr) {
      logger.error('Failed to send feedback notification email:', emailErr);
    }

    return artWork;
  }

  async validateApprovalAccess(id, version, token, isSubmit = false) {
    const requestedVersion = Number(version);
    if (!requestedVersion || !token) {
      throw ApiError.forbidden('Invalid link parameters.');
    }

    const artWork = await ArtWork.findById(id).populate(this.options.defaultPopulate);
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
    }

    const versionEntry = artWork.versions?.find((v) => v.versionNumber === requestedVersion);

    // 1. Basic Token Validation (Allows Read-Only Access)
    if (!versionEntry || versionEntry.approvalToken !== token) {
      throw ApiError.forbidden('This approval link is invalid or expired.');
    }

    // 2. Strict Validation for Submission (Prevents double-submission)
    if (isSubmit) {
      const isCurrentVersion = requestedVersion === artWork.currentVersion;
      const isPendingDecision = !versionEntry.clientDecision || versionEntry.clientDecision === 'Pending';
      const isApproved = artWork.artWorkStatus === 'approved';

      if (!isCurrentVersion || !isPendingDecision || isApproved) {
        throw ApiError.forbidden('This version has already been submitted or approved. You cannot submit again.');
      }
    }

    return artWork;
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
  async sendLink(id, googleDriveLinks, designerName = null, email = null) {
    const artWork = await ArtWork.findById(id).populate('client').populate('product');
    if (!artWork) {
      throw ApiError.notFound('ArtWork not found');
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

    const targetEmailArray = Array.from(targetEmails).filter(Boolean);


    // Save the email back to the document if provided and different
    if (email && (!artWork.sendForApproval || artWork.sendForApproval.email !== email)) {
      if (!artWork.sendForApproval) artWork.sendForApproval = {};
      artWork.sendForApproval.email = email;
      await ArtWork.updateOne({ _id: id }, { $set: { 'sendForApproval.email': email } });
    }

    // When sending for approval, ensure a version entry exists for the current version
    if (!artWork.versions) artWork.versions = [];
    let versionEntry = artWork.versions.find(v => v.versionNumber === artWork.currentVersion);
    const approvalToken = crypto.randomBytes(24).toString('hex');

    if (!versionEntry) {
      versionEntry = {
        versionNumber: artWork.currentVersion || 1,
        artworkImage: artWork.artworkImage,
        googleDriveLink: mainLink,
        googleDriveLinks: linksArray,
        approvalToken,
        designerName: designerName || artWork.sendForApproval?.designerName,
        sentAt: new Date(),
        clientDecision: 'Pending'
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
          designerName: designerName || artWork.sendForApproval?.designerName,
          sentAt: new Date(),
          clientDecision: 'Pending'
        };
        artWork.versions.push(versionEntry);
      } else {
        versionEntry.googleDriveLink = mainLink;
        versionEntry.googleDriveLinks = linksArray;
        versionEntry.approvalToken = approvalToken;
        versionEntry.designerName = designerName || artWork.sendForApproval?.designerName;
        versionEntry.sentAt = new Date();
        versionEntry.clientDecision = 'Pending';
      }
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
    const productName = artWork.product?.productName || artWork.productName || artWork.artWorkNumber || artWork.artWorkNo || 'Artwork';
    const subject = `Artwork Approval Required - ${productName}`;
    const html = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px; background-color: #ffffff;">
        <div style="text-align: center; margin-bottom: 20px;">
          <h2 style="color: #1e3a8a; margin: 0;">Artwork Approval Required</h2>
          <div style="display: inline-block; background-color: #dbeafe; color: #1e40af; padding: 4px 12px; border-radius: 99px; font-weight: bold; font-size: 14px; margin-top: 10px;">
            VERSION ${artWork.currentVersion}
          </div>
        </div>
        
        <p>Dear ${artWork.client?.clientName || 'Client'},</p>
        <p>Your artwork for <strong>${productName}</strong> is ready for review.</p>
        
        <div style="background-color: #f9fafb; border-radius: 8px; padding: 15px; margin: 20px 0; border-left: 4px solid #1e3a8a;">
          <p style="margin: 0; font-weight: bold; color: #374151;">New Revision: Version ${artWork.currentVersion}</p>
          <p style="margin: 5px 0 0 0; font-size: 14px; color: #6b7280;">Please check the updated design and provide your feedback.</p>
        </div>

        <div style="text-align: center; margin: 30px 0;">
          <a href="${approvalLink}" style="display: inline-block; padding: 14px 28px; background-color: #1e3a8a; color: #fff; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px; box-shadow: 0 4px 6px -1px rgba(0, 0, 0, 0.1);">
            Review Artwork & Provide Feedback
          </a>
        </div>
        ${linksArray.length > 0 ? `
        <p>You can also view the files directly on Google Drive:</p>
        <ul>
          ${linksArray.map(link => `<li><a href="${link}">${link}</a></li>`).join('')}
        </ul>
        ` : ''}
        <p>If you have any questions or require further corrections, please use the portal to let us know.</p>
        <br>
        <p>Best regards,</p>
        <p><strong>ParthOffset Team</strong></p>
      </div>
    `;

    const baseMessageId = `<artwork-${artWork._id}-v1@shridaay.com>`;
    const isFirstVersion = artWork.versions.length === 1 && artWork.versions[0].versionNumber === 1;

    const User = require('../../../core/models/user.model');
    let designerEmail = null;
    const resolvedDesignerId = designerName || artWork.sendForApproval?.designerName;
    if (resolvedDesignerId) {
      const designer = await User.findById(resolvedDesignerId);
      if (designer && designer.email) {
        designerEmail = designer.email;
      }
    }

    const adminEmail = process.env.ADMIN_EMAIL || process.env.SMTP_USER || '';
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
      threadMessageId = `<artwork-thread-${artWork._id}-${Date.now()}@shridaay.com>`;
      internalThreadMessageId = `<artwork-internal-${artWork._id}-${Date.now()}@shridaay.com>`;
      isThreadBaseIdGenerated = true;
    }

    const res = await emailService.sendEmail({
      email: targetEmailArray.join(','),
      subject,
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
    }

    if (ccList.length > 0) {
      const internalHtml = `
      <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #333; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 12px; padding: 25px; background-color: #ffffff;">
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
      </div>
      `;

            await emailService.sendEmail({
        email: ccList.join(','),
        subject,
        html: internalHtml,

        ...(!isThreadBaseIdGenerated && internalThreadMessageId ? {
          inReplyTo: internalThreadMessageId,
          references: internalThreadMessageId
        } : {
          messageId: internalThreadMessageId || threadMessageId
        }),
        headers: {
          ...(internalThreadIndex && { 'Thread-Index': internalThreadIndex })
        }
      });
    }



    if (!emailResult.success) {
      throw ApiError.internal('Failed to send email to the client. Please try again.');
    }

    // Save the links to the ArtWork
    artWork.sendForApproval = artWork.sendForApproval || {};
    artWork.sendForApproval.googleDriveLink = mainLink;
    artWork.sendForApproval.googleDriveLinks = linksArray;
    artWork.sendForApproval.status = 'yes';
    artWork.sendForApproval.date = new Date();
    if (isThreadBaseIdGenerated && threadMessageId) {
      artWork.sendForApproval.threadMessageId = threadMessageId;
      artWork.sendForApproval.internalThreadMessageId = internalThreadMessageId;
      artWork.sendForApproval.clientThreadIndex = clientThreadIndex;
      artWork.sendForApproval.internalThreadIndex = internalThreadIndex;
    }

    await artWork.save();

    logger.info('Google Drive links sent to client(s)', {
      artWorkId: id,
      clientEmails: targetEmailArray,
      linksCount: linksArray.length,
      approvalLink
    });

    return { success: true, message: 'Email sent successfully', approvalLink };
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
    await artWork.save();
    return artWork;
  }
}

module.exports = new ArtWorkService();
// restored

