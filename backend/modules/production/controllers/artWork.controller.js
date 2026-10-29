const artWorkService = require('../services/artWork.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const ApiError = require('../../../core/utils/ApiError');





/**
 * Create ArtWork
 * @route POST /admin/art-work
 */
const create = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const artWork = await artWorkService.create(req.body, userId);
  ApiResponse.created('ArtWork created successfully', artWork).send(res);
});

/**
 * Get all ArtWorks with pagination
 * @route GET /admin/art-work
 */
const getAll = asyncHandler(async (req, res) => {
  const result = await artWorkService.getAll(req.query);
  ApiResponse.success('ArtWorks fetched successfully', result).send(res);
});

/**
 * Get ArtWork by ID
 * @route GET /admin/art-work/:id
 */
const getById = asyncHandler(async (req, res) => {
  const artWork = await artWorkService.getById(req.params.id);
  ApiResponse.success('ArtWork fetched successfully', artWork).send(res);
});

/**
 * Get ArtWork with workflow details (Foils, Emboss, Job Sheets)
 * @route GET /admin/art-work/:id/workflow
 */
const getWithWorkflowDetails = asyncHandler(async (req, res) => {
  const result = await artWorkService.getWithWorkflowDetails(req.params.id);
  ApiResponse.success('ArtWork with workflow details fetched successfully', result).send(res);
});

/**
 * Update ArtWork
 * @route PUT /admin/art-work/:id
 * @route PATCH /admin/art-work/:id
 */
const update = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const artWork = await artWorkService.update(req.params.id, req.body, userId);
  ApiResponse.success('ArtWork updated successfully', artWork).send(res);
});

/**
 * Delete ArtWork (soft delete with cascading cleanup)
 * @route DELETE /admin/art-work/:id
 */
const deleteArtWork = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const reason = req.query.reason || req.body?.reason || 'No reason provided';
  const artWork = await artWorkService.delete(req.params.id, userId, reason);
  ApiResponse.success('ArtWork deleted successfully', { _id: artWork._id }).send(res);
});

/**
 * Get pending ArtWorks count
 * @route GET /admin/art-work/pending-count
 */
const getPendingCount = asyncHandler(async (req, res) => {
  const count = await artWorkService.getPendingCount();
  ApiResponse.success('Pending count fetched successfully', { count }).send(res);
});

/**
 * Get ArtWorks by client
 * @route GET /admin/art-work/by-client/:clientId
 */
const getByClient = asyncHandler(async (req, res) => {
  const artWorks = await artWorkService.findByClient(req.params.clientId);
  ApiResponse.success('ArtWorks fetched successfully', artWorks).send(res);
});

/**
 * Get ArtWork by SalesOrderBooking ID
 * @route GET /admin/art-work/by-sob/:sobId
 */
const getBySalesOrderBookingId = asyncHandler(async (req, res) => {
  const artWork = await artWorkService.findBySalesOrderBookingId(req.params.sobId);
  ApiResponse.success('ArtWork fetched successfully', artWork).send(res);
});

/**
 * Get ArtWorks by status done
 * @route GET /admin/art-work/by-status/:status
 */
const getByStatus = asyncHandler(async (req, res) => {
  const artWorks = await artWorkService.findByStatus(req.params.status, req.query);
  ApiResponse.success('ArtWorks fetched successfully', artWorks).send(res);
});

/**
 * Send Google Drive link to client email
 * @route POST /admin/art-work/:id/send-link
 */
const sendLink = asyncHandler(async (req, res) => {
  const fs = require('fs');
  const path = require('path');
  fs.writeFileSync(path.join(__dirname, '../../../scratch/request_body.log'), JSON.stringify({
    body: req.body,
    timestamp: new Date().toISOString()
  }, null, 2));

  const { googleDriveLink, googleDriveLinks, designerName, email, artWorkNumber, artworkPages, viewerEmails, isAttachmentRequired } = req.body;
  const linkToSend = googleDriveLinks || googleDriveLink;
  
  if (!linkToSend && (!artworkPages || artworkPages.length === 0)) {
    throw ApiError.badRequest('Google Drive link or artwork pages are required');
  }



  const userId = req.user?._id || req.user;
  const result = await artWorkService.sendLink(req.params.id, linkToSend, designerName, email, artWorkNumber, artworkPages, userId, viewerEmails, isAttachmentRequired);
  ApiResponse.success(result.message, result).send(res);
});

/**
 * Send Reminder for ArtWork approval
 * @route POST /admin/art-work/:id/send-reminder
 */
const sendReminder = asyncHandler(async (req, res) => {
  const userId = req.user?._id || req.user;
  const result = await artWorkService.sendReminder(req.params.id, req.body, userId);
  ApiResponse.success(result.message, result.data).send(res);
});

module.exports = {
  create,
  getAll,
  getById,
  getWithWorkflowDetails,
  update,
  delete: deleteArtWork,
  getPendingCount,
  getByClient,
  getBySalesOrderBookingId,
  getByStatus,
  sendLink,
  sendReminder,
  syncLinks: asyncHandler(async (req, res) => {
    const { googleDriveLinks, googleDriveLink } = req.body;
    const linkToSync = googleDriveLinks || googleDriveLink;
    if (!linkToSync) {
      throw ApiError.badRequest('Google Drive link is required');
    }

    const linksArray = Array.isArray(linkToSync) ? linkToSync : [linkToSync];
    const googleDriveRegex = /^(https?:\/\/)?((drive\.google\.com\/(file\/d\/|drive\/folders\/|open\?id=))|(docs\.google\.com\/(document\/d\/|spreadsheets\/d\/|presentation\/d\/)))/i;
    
    const invalidLink = linksArray.find(link => !googleDriveRegex.test(link));
    if (invalidLink) {
      throw ApiError.badRequest('Please enter a valid Google Drive file or folder link before sending the artwork to the client.');
    }

    const result = await artWorkService.syncLinks(req.params.id, linkToSync);
    ApiResponse.success(result.message, result).send(res);
  }),

  deleteVersion: asyncHandler(async (req, res) => {
    const userId = req.user?._id || req.user;
    const artWork = await artWorkService.deleteVersion(req.params.id, userId);
    ApiResponse.success('Version deleted successfully', artWork).send(res);
  }),

  revertApproval: asyncHandler(async (req, res) => {
    const userId = req.user?._id || req.user;
    const { User } = require('../../../core/models');
    const user = await User.findById(userId).populate('roles');

    if (!user) {
      throw ApiError.unauthorized('User not found');
    }

    const isAdminOrSuperAdmin = Boolean(
      user.isSuperAdmin ||
      (user.roles && user.roles.some((r) => {
        const name = (typeof r === 'object' ? (r?.roleName || r?.name) : r) || '';
        return String(name).toLowerCase().replace(/\s/g, '').includes('admin');
      })) ||
      (typeof user.roleName === 'string' && user.roleName.toLowerCase().includes('admin'))
    );

    if (!isAdminOrSuperAdmin) {
      throw ApiError.forbidden('Only Admin or Super Admin can revert artwork approval');
    }

    const artWork = await artWorkService.revertApproval(req.params.id, userId);
    ApiResponse.success('Artwork approval reverted back to Approval Pending successfully', artWork).send(res);
  }),
  markNotificationAsRead: asyncHandler(async (req, res) => {
    const artWork = await artWorkService.markNotificationAsRead(req.params.id);
    ApiResponse.success('Notification marked as read successfully', artWork).send(res);
  }),
  viewFeedbackImages: asyncHandler(async (req, res) => {
    const html = await artWorkService.getFeedbackImagesHtml(req.params.id, req.params.version);
    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  }),
  checkArtWorkNumberExists: asyncHandler(async (req, res) => {
    const { artWorkNumber, excludeId, isRepeat } = req.query;
    const isRepeatBool = isRepeat === 'true' || isRepeat === true;
    const exists = await artWorkService.checkArtWorkNumberExists(artWorkNumber, excludeId, isRepeatBool);
    ApiResponse.success('ArtWork number check completed', { exists }).send(res);
  }),

  /**
   * Optimized endpoint for "Select Artwork Batches" modal in Job Sheet Preparation.
   * Server-side pagination, filtering, and pending-qty calculation for sub-second loads.
   * @route GET /admin/art-work/batches-for-job-sheet
   */
  getBatchesForJobSheet: asyncHandler(async (req, res) => {
    const result = await artWorkService.getBatchesForJobSheet(req.query);
    ApiResponse.success('ArtWork batches fetched successfully', result).send(res);
  }),

  /**
   * Cancel approval of an ArtWork (Super Admin / Admin only)
   * @route POST /admin/art-work/:id/cancel-approval
   */
  cancelApproval: asyncHandler(async (req, res) => {
    const userId = req.user?._id || req.user;
    const artWork = await artWorkService.cancelApproval(req.params.id, req.body, userId);
    ApiResponse.success('Artwork approval cancelled successfully', artWork).send(res);
  }),
};
