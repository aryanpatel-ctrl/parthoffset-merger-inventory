const { Joi } = require('./index');

const getGSTDetailsSchema = Joi.object({
  sessionId: Joi.string().required().messages({
    'any.required': 'Session ID is required',
  }),
  gstin: Joi.string().required().length(15).messages({
    'any.required': 'GSTIN is required',
    'string.length': 'GSTIN must be exactly 15 characters',
  }),
  captcha: Joi.string().required().messages({
    'any.required': 'CAPTCHA is required',
  }),
});

module.exports = {
  getGSTDetailsSchema,
};
