const Joi = require('joi');

/**
 * AuditLog Validators
 * Using regex pattern for ObjectId validation (consistent with other validators)
 */

// ObjectId pattern
const objectIdPattern = /^[0-9a-fA-F]{24}$/;

const getAll = {
  query: Joi.object().keys({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(500).default(20),
    moduleName: Joi.string().trim().allow('', null),
    action: Joi.string().valid('CREATE', 'UPDATE', 'DELETE', 'CANCEL', 'create', 'update', 'delete', 'cancel', 'all', 'All Actions').allow('', null),
    userId: Joi.string().pattern(objectIdPattern).allow('', null).messages({
      'string.pattern.base': 'userId must be a valid ObjectId',
    }),
    documentId: Joi.string().pattern(objectIdPattern).allow('', null).messages({
      'string.pattern.base': 'documentId must be a valid ObjectId',
    }),
    startDate: Joi.date().iso().allow('', null),
    endDate: Joi.date().iso().allow('', null),
    search: Joi.string().trim().max(100).allow('', null),
    sortBy: Joi.string().allow('', null),
    sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
    sort: Joi.string().allow('', null),
    status: Joi.alternatives().try(Joi.string(), Joi.number()).allow('', null),
    filter: Joi.alternatives().try(Joi.string(), Joi.object()).allow('', null),
    searchFields: Joi.alternatives().try(Joi.string(), Joi.array()).allow('', null),
  }).unknown(true),
};

const getById = {
  params: Joi.object().keys({
    id: Joi.string().required().pattern(objectIdPattern).messages({
      'string.pattern.base': 'id must be a valid ObjectId',
    }),
  }),
};

const getDocumentHistory = {
  params: Joi.object().keys({
    documentId: Joi.string().required().pattern(objectIdPattern).messages({
      'string.pattern.base': 'documentId must be a valid ObjectId',
    }),
  }),
};

const getModuleActivity = {
  params: Joi.object().keys({
    moduleName: Joi.string().required().trim(),
  }),
  query: Joi.object().keys({
    limit: Joi.number().integer().min(1).max(200).default(50),
  }),
};

const getUserActivity = {
  params: Joi.object().keys({
    userId: Joi.string().required().pattern(objectIdPattern).messages({
      'string.pattern.base': 'userId must be a valid ObjectId',
    }),
  }),
  query: Joi.object().keys({
    limit: Joi.number().integer().min(1).max(200).default(50),
  }),
};

const getStatistics = {
  query: Joi.object().keys({
    startDate: Joi.date().iso(),
    endDate: Joi.date().iso(),
  }),
};

const compareVersions = {
  params: Joi.object().keys({
    id1: Joi.string().required().pattern(objectIdPattern).messages({
      'string.pattern.base': 'id1 must be a valid ObjectId',
    }),
    id2: Joi.string().required().pattern(objectIdPattern).messages({
      'string.pattern.base': 'id2 must be a valid ObjectId',
    }),
  }),
};

module.exports = {
  getAll,
  getById,
  getDocumentHistory,
  getModuleActivity,
  getUserActivity,
  getStatistics,
  compareVersions,
};
