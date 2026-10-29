const reportsService = require('../services/reports.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const { ApiResponse, ApiError } = require('../../../core/utils');
const User = require('../../../core/models').User;

const assertSuperAdmin = async (req) => {
  const user = await User.findById(req.user).populate('roles');
  if (!user) {
    throw ApiError.unauthorized();
  }
  const isSuperAdmin = (user.roles || []).some((role) => {
    const name = String(role?.roleName || '').toLowerCase().replace(/\s/g, '');
    return name.includes('superadmin');
  });
  if (!isSuperAdmin) {
    throw ApiError.forbidden('Only Super Admin can set pending quantity to zero.');
  }
  return user;
};

const assertAdminOrSuperAdmin = async (req) => {
  const user = await User.findById(req.user).populate('roles');
  if (!user) {
    throw ApiError.unauthorized();
  }
  const isAllowed = (user.roles || []).some((role) => {
    const name = String(role?.roleName || '').toLowerCase().replace(/\s/g, '');
    return name.includes('admin') || name.includes('superadmin');
  });
  if (!isAllowed) {
    throw ApiError.forbidden('Access denied. Only Super Admin and Admin can access this report.');
  }
  return user;
};

exports.orderReceivedReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateOrderReceivedReport(res, fromDate, toDate, status);
});

exports.salesOrderBookingReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateSalesOrderBookingReport(res, fromDate, toDate, status);
});

exports.artWorkReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateArtWorkReport(res, fromDate, toDate, status);
});

exports.foilsReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateFoilsReport(res, fromDate, toDate, status);
});

exports.embossReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateEmbossReport(res, fromDate, toDate, status);
});

exports.dieDrawingReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateDieDrawingReport(res, fromDate, toDate, status);
});

exports.printingPlateReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generatePrintingPlateReport(res, fromDate, toDate, status);
});

exports.coatingPlateReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateCoatingPlateReport(res, fromDate, toDate, status);
});

exports.jobSheetReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateJobSheetReport(res, fromDate, toDate, status);
});

exports.jobCardReport = asyncHandler(async (req, res) => {
  const { fromDate, toDate, status } = req.query;
  await reportsService.generateJobCardReport(res, fromDate, toDate, status);
});

// Pending Qty - Paginated list for table
exports.pendingQtyList = asyncHandler(async (req, res) => {
  const result = await reportsService.getPendingQtyList(req.query);

  res.json({
    status: true,
    message: 'Pending quantity report fetched successfully',
    data: result.data || [],
    pagination: {
      total: result.total,
      page: result.page,
      limit: result.limit,
      totalPages: result.totalPages
    }
  });
});

// Pending Qty - Excel download
exports.pendingQtyDownload = asyncHandler(async (req, res) => {
  const { fromDate, toDate, categoryId, paperTypeId, categoryIds, paperTypeIds, categoryName, paperTypeName } = req.query;
  await reportsService.generatePendingQtyReport(res, fromDate, toDate, {
    categoryId,
    paperTypeId,
    categoryIds,
    paperTypeIds,
    categoryName,
    paperTypeName,
    showClosedHistory: req.query.showClosedHistory === 'true'
  });
});

// Pending Qty - Super Admin manual close (remaining pending -> 0)
exports.setPendingQtyZero = asyncHandler(async (req, res) => {
  await assertSuperAdmin(req);
  const result = await reportsService.setPendingQtyToZero(req.body, req.user);
  ApiResponse.success(result.message, result).send(res);
});

// Product-wise Progress Report - Paginated list with real-time stage tracking
exports.productWiseProgressList = asyncHandler(async (req, res) => {
  await assertAdminOrSuperAdmin(req);
  const result = await reportsService.getProductWiseProgress(req.query);
  res.json({
    status: true,
    message: 'Product-wise progress fetched successfully',
    data: result.data,
    summary: result.summary,
    pagination: result.pagination,
  });
});

// Job Card Process Approval Tracking
exports.jobCardProcessTrack = asyncHandler(async (req, res) => {
  await assertAdminOrSuperAdmin(req);
  const result = await reportsService.getJobCardProcessTrack(req.query);
  res.json({
    status: true,
    message: 'Job card process track fetched successfully',
    data: result,
  });
});
