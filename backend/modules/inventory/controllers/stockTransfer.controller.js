const service = require('../services/stockTransfer.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');
const { HTTP_STATUS } = require('../../../core/config/constants');

const create = asyncHandler(async (req, res) => { res.status(HTTP_STATUS.CREATED).json(ApiResponse.success('Stock transfer created', await service.create(req.body, req.user._id))); });
const getAll = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock transfers', await service.getAll(req.query))); });
const getCounts = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock transfer counts', await service.counts())); });
const getById = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock transfer', await service.getById(req.params.id))); });
const update = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock transfer updated', await service.update(req.params.id, req.body, req.user._id))); });
const remove = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock transfer deleted', await service.remove(req.params.id, req.user._id))); });
const submit = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock moved', await service.submit(req.params.id, req.user._id))); });
const cancel = asyncHandler(async (req, res) => { res.json(ApiResponse.success('Stock transfer cancelled', await service.cancel(req.params.id, req.user._id, req.body?.reason))); });

module.exports = { create, getAll, getCounts, getById, update, remove, submit, cancel };
