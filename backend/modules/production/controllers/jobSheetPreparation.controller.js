const jobSheetPreparationService = require('../services/jobSheetPreparation.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const logger = require('../../../core/utils/logger');

exports.create = asyncHandler(async (req, res) => {
  const result = await jobSheetPreparationService.create(req.body, req.user);
  ApiResponse.created('JobSheetPreparation created successfully', result).send(res);
});

exports.getAll = asyncHandler(async (req, res) => {
  logger.info("[DEBUG JOBSHEET GETALL] req.originalUrl: " + req.originalUrl);
  logger.info("[DEBUG JOBSHEET GETALL] req.query: " + JSON.stringify(req.query));
  const result = await jobSheetPreparationService.getAll(req.query);
  ApiResponse.success('JobSheetPreparations fetched successfully', result).send(res);
});

exports.getById = asyncHandler(async (req, res) => {
  const result = await jobSheetPreparationService.getById(req.params.id);
  ApiResponse.success('JobSheetPreparation fetched successfully', result).send(res);
});

exports.update = asyncHandler(async (req, res) => {
  const result = await jobSheetPreparationService.update(req.params.id, req.body, req.user);
  ApiResponse.success('JobSheetPreparation updated successfully', result).send(res);
});

exports.delete = asyncHandler(async (req, res) => {
  const { reason } = req.query;
  await jobSheetPreparationService.delete(req.params.id, req.user, reason || 'No reason provided');
  ApiResponse.success('JobSheetPreparation deleted successfully').send(res);
});

exports.createJobCard = asyncHandler(async (req, res) => {
  const result = await jobSheetPreparationService.createJobCard(req.params.id, req.user);
  ApiResponse.success('Job Card created successfully', result).send(res);
});

exports.sendToProcessApproval = asyncHandler(async (req, res) => {
  const { processType } = req.body;
  const result = await jobSheetPreparationService.sendToProcessApproval(
    req.params.id,
    processType,
    req.user
  );
  ApiResponse.success(`${processType} sent for process approval successfully.`, result).send(res);
});
