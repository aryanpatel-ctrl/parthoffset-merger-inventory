/**
 * Rules the supplier and vendor forms share (a vendor is a supplier of tooling: one master on the server),
 * written to match the server's own checks so a mistake is caught before anything is sent.
 */

// Only a real emoji is refused (curly quotes, dashes, ₹ and the like are ordinary text)
export const EMOJI = /\p{Extended_Pictographic}/u;

// A real address: the ending after the last dot has 2 or more letters, no double dots
export const EMAIL = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/;

// The server's phone rule: an optional leading +, then digits, spaces and -, 6 to 20 characters in all
export const PHONE = /^\+?[0-9][0-9 -]{5,19}$/;
export const PHONE_MESSAGE = "Enter a valid phone number (6 to 20 digits; spaces and - allowed).";

// A person's name: letters (any language), spaces and . , & ( ) ' / -
export const PERSON_NAME = /^[\p{L}\s.,&()'’/-]*$/u;

export const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
export const GSTIN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

// India pincode: 6 digits, not starting with 0
export const PINCODE = /^[1-9]\d{5}$/;
// A WhatsApp group's id (what the WhatsApp Group list of the supplier / vendor form keeps): digits (a dash and digits for an older group), then the group suffix
export const WHATSAPP_GROUP_ID = /^[0-9]+(-[0-9]+)?@g\.us$/;
export const WHATSAPP_GROUP_MESSAGE = "Choose the group from the WhatsApp Group list again.";
export const PINCODE_MESSAGE = "Pincode must be 6 digits and cannot start with 0.";

// The check character of a GST No (the last one), so a typing mistake is caught before the server is asked
export const gstCheckCharacter = (gstin) => {
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let sum = 0;
  for (let i = 0; i < 14; i += 1) {
    const value = chars.indexOf(gstin[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(value / 36) + (value % 36);
  }
  return chars[(36 - (sum % 36)) % 36];
};

/**
 * The message for a GST No and PAN pair, or "" when both are fine (both optional here; the caller adds its own
 * "required" rule). Returns { gstNo, pan } messages.
 */
export const gstPanIssues = (gstNoValue, panValue) => {
  const gst = String(gstNoValue ?? "").trim().toUpperCase();
  const pan = String(panValue ?? "").trim().toUpperCase();
  const out = {};
  if (gst) {
    if (gst.length !== 15) out.gstNo = "GST No must be exactly 15 characters.";
    else if (!GSTIN.test(gst)) out.gstNo = "Invalid GST No format (e.g., 22AAAAA0000A1Z5).";
    else if (gstCheckCharacter(gst) !== gst[14]) out.gstNo = "The last character of this GST No is wrong: check it for a typing mistake.";
  }
  if (pan && !PAN.test(pan)) out.pan = "Invalid PAN format (e.g., ABCDE1234F).";
  else if (pan && GSTIN.test(gst) && gst.substring(2, 12) !== pan) out.pan = `The PAN must be the one inside the GST No (${gst.substring(2, 12)}).`;
  return out;
};
