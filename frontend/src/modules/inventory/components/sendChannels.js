/** Which channels can reach a supplier (shared by the send dialogs) */

export const emailOf = (s) => s?.email || s?.concernPersonEmail || "";

/** Same rule as the server: a usable number (10+ digits) and the supplier's agreement */
export const whatsappReadiness = (supplier, status) => {
  if (!status?.canWhatsApp) {
    if (status?.whatsapp?.enabled === false) return { ok: false, reason: "WhatsApp is temporarily unavailable" };
    return { ok: false, reason: status?.whatsapp?.limitReached ? "Monthly WhatsApp limit reached" : "WhatsApp is not set up" };
  }
  const digits = String(supplier?.whatsappNumber || "").replace(/\D/g, "");
  if (digits.length < 10) return { ok: false, reason: "No WhatsApp number" };
  if (!supplier?.whatsappConsent?.given) return { ok: false, reason: "No consent yet" };
  return { ok: true };
};

/** Best default: both when possible, otherwise what works */
export const defaultChannel = (status, recipients = []) => {
  const canEmail = !!status?.canEmail;
  const anyWhatsApp = recipients.some((s) => whatsappReadiness(s, status).ok);
  if (canEmail && anyWhatsApp) return "both";
  if (canEmail) return "email";
  if (anyWhatsApp) return "whatsapp";
  return "manual";
};
