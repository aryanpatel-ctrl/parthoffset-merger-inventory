const dashboardService = require('../services/dashboard.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

exports.getProcessApprovalStats = asyncHandler(async (req, res) => {
  const result = await dashboardService.getProcessApprovalStats();
  ApiResponse.success('Process approval stats fetched successfully', result).send(res);
});

exports.getSummaryCounts = asyncHandler(async (req, res) => {
  const result = await dashboardService.getSummaryCounts();
  ApiResponse.success('Summary counts fetched successfully', result).send(res);
});

exports.getChartStats = asyncHandler(async (req, res) => {
  const result = await dashboardService.getChartStats();
  ApiResponse.success('Chart stats fetched successfully', result).send(res);
});

exports.getSummary = asyncHandler(async (req, res) => {
  const result = await dashboardService.getSummary(req.query);
  ApiResponse.success('Dashboard summary fetched successfully', result).send(res);
});
