/**
 * Manufacturing Module Service
 * Handles all manufacturing API calls:
 * - Job Work Challan (Outward / Inward)
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

// ============================================
// JOB WORK CHALLAN SERVICE
// ============================================
/**
 * Job Work Challan Service
 * Manages outward/inward job work with vendors
 * @property {Function} getAll - Get all challans with pagination
 * @property {Function} getById - Get challan by ID
 * @property {Function} update - Update challan
 * @property {Function} delete - Delete challan
 * @property {Function} createOutward - Create outward challan
 * @property {Function} createInward - Create inward challan
 * @property {Function} getPendingOutward - Get pending outward challans
 * @property {Function} getReadyForInward - Get challans ready for inward
 * @property {Function} getByVendor - Get challans by vendor
 * @property {Function} getByJobCard - Get challans by job card
 * @property {Function} send - Send challan to vendor
 * @property {Function} acknowledge - Vendor acknowledges receipt
 * @property {Function} updateStatus - Update challan status
 * @property {Function} receive - Receive goods back
 * @property {Function} close - Close challan
 * @property {Function} cancel - Cancel challan
 */
export const jobWorkChallanService = {
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${ENDPOINTS.JOB_WORK_CHALLAN.LIST}${queryString}`);
  },
  getById: async (id) => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.DETAIL(id)),
  update: async (id, data) => apiClient.put(ENDPOINTS.JOB_WORK_CHALLAN.UPDATE(id), data),
  delete: async (id) => apiClient.delete(ENDPOINTS.JOB_WORK_CHALLAN.DELETE(id)),
  createOutward: async (data) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.CREATE_OUTWARD, data),
  createInward: async (data) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.CREATE_INWARD, data),
  getPendingOutward: async () => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.PENDING_OUTWARD),
  getReadyForInward: async () => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.READY_FOR_INWARD),
  getByVendor: async (vendorId) => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.BY_VENDOR(vendorId)),
  getByJobCard: async (jobCardId) => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.BY_JOB_CARD(jobCardId)),
  // Job Work Reservation System - Get Job Cards with available items (filtered dropdown)
  getJobCardsWithItems: async () => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.JOB_CARDS_WITH_ITEMS),
  // Job Work Reservation System - Get available items from Material Issue
  getAvailableItems: async (jobCardId) => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.AVAILABLE_ITEMS(jobCardId)),
  getMaterialIssues: async (jobCardId) => apiClient.get(ENDPOINTS.JOB_WORK_CHALLAN.MATERIAL_ISSUES(jobCardId)),
  validateItems: async (id) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.VALIDATE(id)),
  send: async (id) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.SEND(id)),
  acknowledge: async (id) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.ACKNOWLEDGE(id)),
  updateStatus: async (id, data) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.UPDATE_STATUS(id), data),
  receive: async (id) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.RECEIVE(id)),
  close: async (id) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.CLOSE(id)),
  cancel: async (id, data) => apiClient.post(ENDPOINTS.JOB_WORK_CHALLAN.CANCEL(id), data),
};

// ============================================
// COMBINED EXPORT
// ============================================
export const manufacturingModuleService = {
  jobWorkChallan: jobWorkChallanService,
};

export default manufacturingModuleService;
