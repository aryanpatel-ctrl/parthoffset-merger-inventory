import apiClient from "../client";
import { buildQueryParams } from "../endpoints";

/**
 * Certificate of Analysis (the old team's screen, 2026-12-21): the saved certificates, the dispatched products a
 * certificate is made from, what one says (read only) and the SOBs one may be made from before they go. The client
 * ignores `params`: every query string is built here
 */
const BASE_URL = "/certificate-of-analysis";

const certificateOfAnalysisService = {
  getAll: (params = {}) => apiClient.get(`${BASE_URL}${buildQueryParams(params)}`),
  getById: (id) => apiClient.get(`${BASE_URL}/${id}`),
  /** Saved: a new one, or the live one of its SOB, product and batch changed (the old team's save) */
  create: (data) => apiClient.post(BASE_URL, data),
  update: (id, data) => apiClient.put(`${BASE_URL}/${id}`, data),
  /** Cancelled with a reason (a certificate is never deleted) */
  cancel: (id, reason) => apiClient.post(`${BASE_URL}/${id}/cancel`, { reason }),
  /** The dispatched product lines without a certificate (?page, limit, client, status, search) */
  getDispatchedProducts: (params = {}) => apiClient.get(`${BASE_URL}/dispatched-products${buildQueryParams(params)}`),
  /** What a certificate says: ?dispatchId, sobNo, productName, batchNo */
  getDetails: (params = {}) => apiClient.get(`${BASE_URL}/details${buildQueryParams(params)}`),
  /** The SOBs with a completed Job Sheet (the Create button's list) */
  getSobOptions: (params = {}) => apiClient.get(`${BASE_URL}/sob-options${buildQueryParams(params)}`),
};

export default certificateOfAnalysisService;
