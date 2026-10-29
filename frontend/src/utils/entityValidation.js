/**
 * Entity Validation Utilities
 *
 * Shared validation patterns for Client/Vendor/Supplier forms.
 * Extracted from Custom*Model.jsx components for reusability.
 */

// Common Regex Patterns
export const VALIDATION_PATTERNS = {
  // PAN: 5 letters, 4 digits, 1 letter (e.g., ABCDE1234F)
  PAN: /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/,

  // GST: 15 characters (e.g., 22AAAAA0000A1Z5)
  GST: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/,

  // Email (standard format)
  EMAIL: /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/,

  // Email (strict - 3+ char TLD)
  EMAIL_STRICT: /^[a-zA-Z0-9._%+-]+@([a-zA-Z0-9-]+\.)+[a-zA-Z]{3,}$/,

  // Phone: Allows digits, +, and spaces
  PHONE: /^[0-9+\s]+$/,

  // Phone: Exactly 10 digits
  PHONE_10_DIGIT: /^[0-9]{10}$/,

  // Pincode: Exactly 6 digits
  PINCODE: /^\d{6}$/,

  // Alphabetic only (with spaces)
  ALPHA_ONLY: /^[a-zA-Z\s]*$/,

  // Alphanumeric (with spaces)
  ALPHANUMERIC: /^[a-zA-Z0-9\s]*$/,

  // No emojis
  EMOJI: /(\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/,

  // Website URL
  URL: /^(https?:\/\/)?([\da-z.-]+)\.([a-z.]{2,6})([/\w .-]*)*\/?$/,
};

/**
 * Validate PAN number
 */
export const validatePAN = (pan, required = false) => {
  const value = String(pan || "").trim().toUpperCase();

  if (!value) {
    return required ? "PAN is required." : null;
  }

  if (!VALIDATION_PATTERNS.PAN.test(value)) {
    return "Invalid PAN format (e.g., ABCDE1234F).";
  }

  return null;
};

/**
 * Validate GST number
 */
export const validateGST = (gstNo, required = false) => {
  const value = String(gstNo || "").trim().toUpperCase();

  if (!value) {
    return required ? "GST No is required." : null;
  }

  if (value.length !== 15) {
    return "GST No must be exactly 15 characters.";
  }

  if (!VALIDATION_PATTERNS.GST.test(value)) {
    return "Invalid GST No format (e.g., 22AAAAA0000A1Z5).";
  }

  return null;
};

/**
 * Validate email address
 */
export const validateEmail = (email, required = false, strict = false) => {
  const value = String(email || "").trim();

  if (!value) {
    return required ? "Email is required." : null;
  }

  const pattern = strict ? VALIDATION_PATTERNS.EMAIL_STRICT : VALIDATION_PATTERNS.EMAIL;
  if (!pattern.test(value)) {
    return "Invalid email format.";
  }

  return null;
};

/**
 * Validate phone number
 */
export const validatePhone = (phone, required = true, minLength = 10) => {
  const value = String(phone || "").trim();

  if (!value) {
    return required ? "Phone number is required." : null;
  }

  if (!VALIDATION_PATTERNS.PHONE.test(value)) {
    return "Phone number must be numeric, '+', and spaces only.";
  }

  // Remove non-digits for length check
  const digitsOnly = value.replace(/[^0-9]/g, "");
  if (digitsOnly.length < minLength) {
    return `Phone number must have at least ${minLength} digits.`;
  }

  return null;
};

/**
 * Validate pincode
 */
export const validatePincode = (pincode, required = true) => {
  const value = String(pincode || "").trim();

  if (!value) {
    return required ? "Pincode is required." : null;
  }

  if (!VALIDATION_PATTERNS.PINCODE.test(value)) {
    return "Pincode must be exactly 6 digits.";
  }

  return null;
};

/**
 * Validate required field with length constraints
 */
export const validateRequired = (value, fieldName, options = {}) => {
  const {
    required = true,
    minLength = 1,
    maxLength = 50,
    alphaOnly = false,
    noEmoji = true,
  } = options;

  const trimmed = String(value || "").trim();

  if (!trimmed) {
    return required ? `${fieldName} is required.` : null;
  }

  if (trimmed.length < minLength) {
    return `Minimum ${minLength} characters required.`;
  }

  if (trimmed.length > maxLength) {
    return `Maximum ${maxLength} characters allowed.`;
  }

  if (noEmoji && VALIDATION_PATTERNS.EMOJI.test(trimmed)) {
    return "Emojis are not allowed.";
  }

  if (alphaOnly && !VALIDATION_PATTERNS.ALPHA_ONLY.test(trimmed)) {
    return "Only letters and spaces are allowed.";
  }

  return null;
};

/**
 * Validate payment terms
 */
export const validatePaymentTerms = (paymentTerms, required = true) => {
  const value = String(paymentTerms || "").trim();

  if (!value) {
    return required ? "Payment Terms is required." : null;
  }

  if (value.length < 3) {
    return "Payment Terms must be at least 3 characters.";
  }

  if (value.length > 50) {
    return "Payment Terms must be at most 50 characters.";
  }

  return null;
};

/**
 * Validate website URL
 */
export const validateWebsite = (website, required = false) => {
  const value = String(website || "").trim();

  if (!value) {
    return required ? "Website is required." : null;
  }

  if (!VALIDATION_PATTERNS.URL.test(value)) {
    return "Invalid website URL.";
  }

  return null;
};

/**
 * Client Validation Schema
 */
export const validateClient = (client, isFactory = false) => {
  const errors = {};

  // Basic fields
  const clientNameError = validateRequired(client.clientName, "Client Name", {
    required: true,
    maxLength: 50,
    noEmoji: true,
  });
  if (clientNameError) errors.clientName = clientNameError;

  const mailingNameError = validateRequired(client.mailingName, "Mailing Name", { required: true });
  if (mailingNameError) errors.mailingName = mailingNameError;

  const phoneError = validatePhone(client.companyNumber, true);
  if (phoneError) errors.companyNumber = phoneError;

  // Office Address
  if (!client.officeAddress) errors.officeAddress = "Office Address is required.";
  if (!client.officeCountry) errors.officeCountry = "Office Country is required.";
  if (!client.officeState) errors.officeState = "Office State is required.";
  if (!client.officeCity) errors.officeCity = "Office City is required.";
  if (!client.officeDist) errors.officeDist = "Office Dist is required.";

  const officePincodeError = validatePincode(client.officePincode);
  if (officePincodeError) errors.officePincode = officePincodeError;

  // Factory Address (conditional)
  if (isFactory) {
    if (!client.factoryAddress) errors.factoryAddress = "Factory Address is required.";
    if (!client.factoryCountry) errors.factoryCountry = "Factory Country is required.";
    if (!client.factoryState) errors.factoryState = "Factory State is required.";
    if (!client.factoryCity) errors.factoryCity = "Factory City is required.";
    if (!client.factoryDist) errors.factoryDist = "Factory Dist is required.";

    const factoryPincodeError = validatePincode(client.factoryPincode);
    if (factoryPincodeError) errors.factoryPincode = factoryPincodeError;
  }

  // GST & PAN
  const gstError = validateGST(client.gstNo);
  if (gstError) errors.gstNo = gstError;

  const panError = validatePAN(client.pan);
  if (panError) errors.pan = panError;

  // Optional fields
  const emailError = validateEmail(client.email, false);
  if (emailError) errors.email = emailError;

  // Status
  if (!client.status) errors.status = "Status is required.";

  return errors;
};

/**
 * Vendor Validation Schema
 */
export const validateVendor = (vendor) => {
  const errors = {};

  // Basic fields
  if (!vendor.vendorCode) errors.vendorCode = "Vendor ID is required.";

  const vendorNameError = validateRequired(vendor.vendorName, "Vendor Name", {
    required: true,
    maxLength: 50,
    noEmoji: true,
  });
  if (vendorNameError) errors.vendorName = vendorNameError;

  const mailingNameError = validateRequired(vendor.mailingName, "Mailing Name", { required: true });
  if (mailingNameError) errors.mailingName = mailingNameError;

  const phoneError = validatePhone(vendor.phoneNo, true);
  if (phoneError) errors.phoneNo = phoneError;

  // Address
  if (!vendor.officeAddress) errors.officeAddress = "Office Address is required.";
  if (!vendor.country) errors.country = "Country is required.";
  if (!vendor.state) errors.state = "State is required.";
  if (!vendor.city) errors.city = "City is required.";

  const pincodeError = validatePincode(vendor.pincode);
  if (pincodeError) errors.pincode = pincodeError;

  // GST & PAN
  const gstError = validateGST(vendor.gstNo);
  if (gstError) errors.gstNo = gstError;

  const panError = validatePAN(vendor.pan);
  if (panError) errors.pan = panError;

  // Concern Person
  const concernNameError = validateRequired(vendor.concernPersonName, "Concern Person Name", {
    required: true,
    alphaOnly: true,
  });
  if (concernNameError) errors.concernPersonName = concernNameError;

  const concernPhoneError = validatePhone(vendor.concernPersonPhoneNo, true);
  if (concernPhoneError) errors.concernPersonPhoneNo = concernPhoneError;

  // Payment Terms
  const paymentTermsError = validatePaymentTerms(vendor.paymentTerms);
  if (paymentTermsError) errors.paymentTerms = paymentTermsError;

  // Optional fields
  const emailError = validateEmail(vendor.email, true);
  if (emailError) errors.email = emailError;

  const concernEmailError = validateEmail(vendor.concernPersonEmail, false);
  if (concernEmailError) errors.concernPersonEmail = concernEmailError;

  // Status
  if (!vendor.status) errors.status = "Status is required.";

  return errors;
};

/**
 * Supplier Validation Schema
 */
export const validateSupplier = (supplier) => {
  const errors = {};

  // Basic fields
  if (!supplier.supplierCode) errors.supplierCode = "Supplier ID is required.";

  const supplierNameError = validateRequired(supplier.supplierName, "Supplier Name", {
    required: true,
    maxLength: 50,
    noEmoji: true,
  });
  if (supplierNameError) errors.supplierName = supplierNameError;

  const mailingNameError = validateRequired(supplier.mailingName, "Mailing Name", { required: true });
  if (mailingNameError) errors.mailingName = mailingNameError;

  const phoneError = validatePhone(supplier.phoneNo, true);
  if (phoneError) errors.phoneNo = phoneError;

  // Address
  if (!supplier.officeAddress) errors.officeAddress = "Office Address is required.";
  if (!supplier.country) errors.country = "Country is required.";
  if (!supplier.state) errors.state = "State is required.";
  if (!supplier.city) errors.city = "City is required.";

  const pincodeError = validatePincode(supplier.pincode);
  if (pincodeError) errors.pincode = pincodeError;

  // GST & PAN
  const gstError = validateGST(supplier.gstNo);
  if (gstError) errors.gstNo = gstError;

  const panError = validatePAN(supplier.pan);
  if (panError) errors.pan = panError;

  // Concern Person
  const concernNameError = validateRequired(supplier.concernPersonName, "Concern Person Name", {
    required: true,
    alphaOnly: true,
  });
  if (concernNameError) errors.concernPersonName = concernNameError;

  const concernPhoneError = validatePhone(supplier.concernPersonPhoneNo, true);
  if (concernPhoneError) errors.concernPersonPhoneNo = concernPhoneError;

  // Email (required for supplier)
  const emailError = validateEmail(supplier.email, true);
  if (emailError) errors.email = emailError;

  const concernEmailError = validateEmail(supplier.concernPersonEmail, true);
  if (concernEmailError) errors.concernPersonEmail = concernEmailError;

  // Payment Terms
  const paymentTermsError = validatePaymentTerms(supplier.paymentTerms);
  if (paymentTermsError) errors.paymentTerms = paymentTermsError;

  // Status
  if (!supplier.status) errors.status = "Status is required.";

  return errors;
};

export default {
  VALIDATION_PATTERNS,
  validatePAN,
  validateGST,
  validateEmail,
  validatePhone,
  validatePincode,
  validateRequired,
  validatePaymentTerms,
  validateWebsite,
  validateClient,
  validateVendor,
  validateSupplier,
};
