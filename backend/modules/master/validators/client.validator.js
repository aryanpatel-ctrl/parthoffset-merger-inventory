const { Joi, patterns } = require('../../../validators');

const isIndia = (country) => {
  if (!country) return false;
  if (typeof country === 'string') {
    const normalized = country.trim().toLowerCase();
    return normalized === 'in' || normalized === 'india';
  }
  return country.iso2 === 'IN' || String(country.name || '').trim().toLowerCase() === 'india';
};

const hasSelectedLocation = (location) => {
  if (!location) return false;
  if (typeof location === 'string') return location.trim().length > 0;
  return !!String(location.id ?? location.iso2 ?? location.name ?? '').trim();
};

const indiaCountrySchema = Joi.any().required().custom((value, helpers) => {
  if (isIndia(value)) return value;
  return helpers.error('any.invalid');
});

const optionalLocation = Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null);
const optionalText = (max) => Joi.string().trim().max(max).allow('', null);
const optionalPincode = Joi.string().trim().max(20).allow('', null);

const requiredLocation = (label) =>
  Joi.any().required().custom((value, helpers) => {
    if (!hasSelectedLocation(value)) {
      return helpers.message(`${label} is required`);
    }
    return value;
  }).messages({
    'any.required': `${label} is required`,
  });

const requiredText = (label, max) =>
  Joi.any().required().custom((value, helpers) => {
    const text = String(value || '').trim();
    if (!text) {
      return helpers.message(`${label} is required`);
    }
    if (text.length > max) {
      return helpers.message(`${label} must be at most ${max} characters`);
    }
    return value;
  }).messages({
    'any.required': `${label} is required`,
  });

const requiredIndiaPincode = (label) =>
  Joi.any().required().custom((value, helpers) => {
    const pincode = String(value || '').trim();
    if (!pincode) {
      return helpers.message(`${label} is required`);
    }
    if (pincode.length > 20) {
      return helpers.message(`${label} must be at most 20 characters`);
    }
    if (!/^\d{6}$/.test(pincode)) {
      return helpers.message('Pincode must be exactly 6 digits');
    }
    return value;
  }).messages({
    'any.required': `${label} is required`,
  });

const requireLocationForIndia = (countryField, label) =>
  Joi.when(countryField, {
    is: indiaCountrySchema,
    then: requiredLocation(label),
    otherwise: optionalLocation,
  });

const requireTextForIndia = (countryField, label, max) =>
  Joi.when(countryField, {
    is: indiaCountrySchema,
    then: requiredText(label, max),
    otherwise: optionalText(max),
  });

const indiaPincode = (countryField, label) =>
  Joi.when(countryField, {
    is: indiaCountrySchema,
    then: requiredIndiaPincode(label),
    otherwise: optionalPincode,
  });

const requireFactoryLocationForIndia = (label) =>
  Joi.when('isFactory', {
    is: Joi.valid(true, 'true', 1, '1'),
    then: requireLocationForIndia('factoryCountry', label),
    otherwise: optionalLocation,
  });

const requireFactoryTextForIndia = (label, max) =>
  Joi.when('isFactory', {
    is: Joi.valid(true, 'true', 1, '1'),
    then: requireTextForIndia('factoryCountry', label, max),
    otherwise: optionalText(max),
  });

const factoryIndiaPincode = (label) =>
  Joi.when('isFactory', {
    is: Joi.valid(true, 'true', 1, '1'),
    then: indiaPincode('factoryCountry', label),
    otherwise: optionalPincode,
  });

/**
 * Factory Unit Schema (for additional factory addresses)
 */
const factoryUnitSchema = Joi.object({
  _id: Joi.any().strip(),
  unitName: Joi.string().trim().max(50).allow('', null),
  address: Joi.string().trim().max(500).allow('', null),
  country: Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null),
  state: requireLocationForIndia('country', 'State'),
  city: requireLocationForIndia('country', 'City'),
  dist: requireTextForIndia('country', 'Dist', 100),
  // Pincode: alphanumeric for international, validated on frontend for country-specific rules
  pincode: indiaPincode('country', 'Pincode'),
  concernPersonName: patterns.name.allow('', null),
  concernPersonPhoneNo: Joi.string().trim().max(15).allow('', null),
  concernPersonEmail: patterns.email.allow('', null),
});

/**
 * Create client validation schema
 */
const createClientSchema = Joi.object({
  clientCode: Joi.string().trim().uppercase().max(30).allow('', null),
  clientName: patterns.name.allow('', null),
  mailingName: Joi.string().trim().max(200).allow('', null),
  companyNumber: Joi.string()
    .trim()
    .pattern(/^\+?[0-9\s]+$/)
    .min(10)
    .max(25)
    .allow('', null)
    .messages({
      'string.pattern.base': 'Company phone no. must contain only digits, spaces, and an optional leading "+"',
      'string.min': 'Company phone no. must be at least 10 digits',
      'string.max': 'Company phone no. must be at most 25 characters'
    }),
  // Office Address
  officeAddress: Joi.string().trim().max(500).allow('', null),
  officeCountry: Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null),
  officeState: requireLocationForIndia('officeCountry', 'Office State'),
  officeCity: requireLocationForIndia('officeCountry', 'Office City'),
  officeDist: requireTextForIndia('officeCountry', 'Office Dist', 100),
  // Pincode: alphanumeric for international, validated on frontend for country-specific rules
  officePincode: indiaPincode('officeCountry', 'Office Pincode'),
  // Factory Address
  factoryAddress: Joi.string().trim().max(500).allow('', null),
  factoryCountry: Joi.alternatives().try(Joi.object(), Joi.string().allow('', null)).allow(null),
  factoryState: requireFactoryLocationForIndia('Factory State'),
  factoryCity: requireFactoryLocationForIndia('Factory City'),
  factoryDist: requireFactoryTextForIndia('Factory Dist', 100),
  // Pincode: alphanumeric for international, validated on frontend for country-specific rules
  factoryPincode: factoryIndiaPincode('Factory Pincode'),
  // Contact Info
  email: patterns.email.allow('', null),
  website: Joi.string().trim().max(200).allow('', null),
  // PAN/Tax ID: max 10 for India, flexible for international (validated on frontend)
  pan: Joi.string().trim().max(50).allow('', null),
  // GST/Tax ID: max 15 for India, flexible for international (validated on frontend)
  gstNo: Joi.string().trim().max(50).allow('', null),
  // Office Contact Person
  officeConcernPersonName: patterns.name.allow('', null),
  officeConcernPersonPhoneNo: Joi.string().trim().max(25).allow('', null),
  officeConcernPersonEmail: patterns.email.allow('', null),
  // Factory Contact Person
  factoryConcernPersonName: patterns.name.allow('', null),
  factoryConcernPersonPhoneNo: Joi.string().trim().max(25).allow('', null),
  factoryConcernPersonEmail: patterns.email.allow('', null),
  // General Contact Person
  concernPersonName: patterns.name.allow('', null),
  concernPersonPhoneNo: Joi.string().trim().max(25).allow('', null),
  concernPersonEmail: patterns.email.allow('', null),
  // Flags
  isFactory: Joi.string().valid('true', 'false').default('false'),
  isSameAddress: Joi.boolean().default(false),
  addMoreFactories: Joi.string().valid('true', 'false').default('false'),
  // Additional Factory Units (max 2)
  factoryUnits: Joi.array().items(factoryUnitSchema).max(2).default([]),
  status: patterns.status.default(1),
});

/**
 * Update client validation schema
 */
const updateClientSchema = createClientSchema.keys({
  status: patterns.status,
  cancelReason: Joi.string().trim().allow('', null),
  editReasons: Joi.string().trim().allow('', null),
  isRevoked: Joi.boolean().allow(null),
}).unknown(true);

module.exports = {
  createClientSchema,
  updateClientSchema,
};
