const categoryService = require('../services/category.service');
const asyncHandler = require('../../../core/utils/asyncHandler');
const ApiResponse = require('../../../core/utils/ApiResponse');

/**
 * Create category
 * POST /admin/category
 */
exports.create = asyncHandler(async (req, res) => {
  const category = await categoryService.create(req.body, req.user);
  ApiResponse.created('Category created successfully', category).send(res);
});

/**
 * Get all categories (Master listing page)
 * GET /admin/category
 */
exports.getAll = asyncHandler(async (req, res) => {
  const result = await categoryService.getAll(req.query);
  ApiResponse.success('Categories fetched successfully', result).send(res);
});

/**
 * Get allowed categories (for Order Received flow)
 * GET /admin/category/allowed
 */
exports.getAllowed = asyncHandler(async (req, res) => {
  const result = await categoryService.getAllowedCategories(req.query);
  ApiResponse.success('Allowed categories fetched successfully', result).send(res);
});

/**
 * Get category by ID
 * GET /admin/category/:id
 */
exports.getById = asyncHandler(async (req, res) => {
  const category = await categoryService.getById(req.params.id);
  ApiResponse.success('Category fetched successfully', category).send(res);
});

/**
 * Update category
 * PUT /admin/category/:id
 */
exports.update = asyncHandler(async (req, res) => {
  const category = await categoryService.update(req.params.id, req.body, req.user);
  ApiResponse.success('Category updated successfully', category).send(res);
});

/**
 * Delete category (soft delete)
 * DELETE /admin/category/:id
 */
exports.delete = asyncHandler(async (req, res) => {
  await categoryService.delete(req.params.id, req.user, req.query.reason);
  ApiResponse.success('Category deleted successfully').send(res);
});
