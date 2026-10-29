/**
 * One wording for failed requests, whichever client made them (api/client.js, callApi).
 * The server's own message wins; these are the fallbacks by HTTP status.
 */

export const NETWORK_ERROR_MESSAGE = "Can't reach the server. Check your connection and try again.";

export const messageForStatus = (status) => {
  if (status === 400) return "The request was not valid.";
  if (status === 401) return "Your session has expired. Please sign in again.";
  if (status === 403) return "You don't have permission to do this.";
  if (status === 404) return "Not found. It may have been deleted or moved.";
  if (status === 409) return "This record was changed by someone else. Reload and try again.";
  if (status === 413) return "The file is too large.";
  if (status === 422) return "Some of the values are not valid.";
  if (status === 429) return "Too many requests. Please wait a moment and try again.";
  if (status >= 500) return "Server error. Please try again in a moment.";
  return status ? `Request failed (${status}).` : "Request failed.";
};

// A validation refusal's generic heading: the first field message tells what is wrong
const GENERIC_REFUSALS = ["Validation failed", "Invalid parameters", "Invalid query parameters"];

/** The first field message of a body's errors[] (Joi wraps the field name in quotes: dropped) */
const firstErrorOf = (body) => {
  const first = Array.isArray(body.errors) ? body.errors[0] : null;
  const text = typeof first === "string" ? first : first && typeof first.message === "string" ? first.message : "";
  return text.replace(/"/g, "");
};

/** The server's message from a JSON body ({ message } or { errors: [...] }), if it sent one */
export const serverMessageOf = (body) => {
  if (!body || typeof body !== "object") return "";
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (message && !GENERIC_REFUSALS.includes(message)) return body.message;
  return firstErrorOf(body) || message;
};

/**
 * The message for a failed response: the server's, else the status fallback. A non-JSON body
 * (an HTML error page, "Route Not Found" text from a proxy) is not shown to the user as-is.
 */
export const errorMessageFor = (status, body) => serverMessageOf(body) || messageForStatus(status);

/** fetch() itself failed (offline, DNS, CORS, server down) */
export const isNetworkError = (error) =>
  error instanceof TypeError && /fetch|network|load failed/i.test(error.message || "");
