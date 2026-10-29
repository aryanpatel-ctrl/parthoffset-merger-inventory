/**
 * Reports Service
 * Handles all reporting and audit operations
 * Replaces: deletelogsApiAdapter + report functions from various adapters
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

export const reportsService = {
  // ==================== ORDER RECEIVED REPORT ====================
  orderReceived: {
    /**
     * Get order received report
     * @param {Object} params - Report parameters (dateFrom, dateTo, client, status)
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.ORDER_RECEIVED}${queryString}`);
    },
  },

  // ==================== SALES ORDER BOOKING REPORT ====================
  salesOrderBooking: {
    /**
     * Get sales order booking report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.SALES_ORDER_BOOKING}${queryString}`);
    },
  },

  // ==================== ART WORK REPORT ====================
  artWork: {
    /**
     * Get art work report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.ART_WORK}${queryString}`);
    },
  },

  // ==================== JOB SHEET PREPARATION REPORT ====================
  jobSheetPreparation: {
    /**
     * Get job sheet preparation report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.JOB_SHEET_PREPARATION}${queryString}`);
    },
  },

  // ==================== FOILS REPORT ====================
  foils: {
    /**
     * Get foils report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.FOILS}${queryString}`);
    },
  },

  // ==================== EMBOSS REPORT ====================
  emboss: {
    /**
     * Get emboss report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.EMBOSS}${queryString}`);
    },
  },

  // ==================== DIE DRAWING REPORT ====================
  dieDrawing: {
    /**
     * Get die drawing report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.DIE_DRAWING}${queryString}`);
    },
  },

  // ==================== PRINTING PLATE REPORT ====================
  printingPlate: {
    /**
     * Get printing plate report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.PRINTING_PLATE}${queryString}`);
    },
  },

  // ==================== COATING PLATE REPORT ====================
  coatingPlate: {
    /**
     * Get coating plate report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.COATING_PLATE}${queryString}`);
    },
  },

  // ==================== PENDING QUANTITY REPORT ====================
  pendingQty: {
    /**
     * Get pending quantity report
     * @param {Object} params - Report parameters
     * @returns {Promise<Object>} Report data
     */
    getReport: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.REPORTS.PENDING_QTY}${queryString}`);
    },

    /**
     * Super Admin: set remaining pending quantity to 0 (production qty unchanged)
     * @param {Object} data - { jobSheetId, sobNo, artWorkNo, batchName, reason }
     */
    setPendingZero: async (data) => {
      return apiClient.post('/report-pending-qty/set-pending-zero', data);
    },
  },

  // ==================== AUDIT LOGS ====================
  auditLogs: {
    /**
     * Get all audit logs
     * @param {Object} params - Query parameters (page, limit, moduleName, action, userId)
     * @returns {Promise<Object>} List of audit logs
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.AUDIT_LOGS.LIST}${queryString}`);
    },

    /**
     * Get audit log by ID
     * @param {string} id - Audit log ID
     * @returns {Promise<Object>} Audit log details with hydrated references
     */
    getById: async (id) => {
      return apiClient.get(ENDPOINTS.AUDIT_LOGS.DETAIL(id));
    },

    /**
     * Get available modules for filtering
     * @returns {Promise<Array>} List of module names
     */
    getModules: async () => {
      return apiClient.get(ENDPOINTS.AUDIT_LOGS.MODULES);
    },

    /**
     * Get audit statistics
     * @param {Object} params - Query parameters (startDate, endDate)
     * @returns {Promise<Object>} Statistics by action, module, user
     */
    getStatistics: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.AUDIT_LOGS.STATISTICS}${queryString}`);
    },

    /**
     * Get document history
     * @param {string} documentId - Document ID to get history for
     * @returns {Promise<Array>} List of changes for the document
     */
    getDocumentHistory: async (documentId) => {
      return apiClient.get(ENDPOINTS.AUDIT_LOGS.DOCUMENT_HISTORY(documentId));
    },
  },

  // ==================== DASHBOARD ====================
  dashboard: {
    /**
     * Get dashboard statistics
     * @returns {Promise<Object>} Dashboard stats
     */
    getStats: async () => {
      return apiClient.get(ENDPOINTS.DASHBOARD.STATS);
    },

    /**
     * Get dashboard charts data
     * @param {Object} params - Chart parameters (dateRange, type)
     * @returns {Promise<Object>} Charts data
     */
    getCharts: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.DASHBOARD.CHARTS}${queryString}`);
    },
  },
};

// Export individual report services for convenience
export const orderReceivedReportService = reportsService.orderReceived;
export const salesOrderBookingReportService = reportsService.salesOrderBooking;
export const artWorkReportService = reportsService.artWork;
export const jobSheetPreparationReportService = reportsService.jobSheetPreparation;
export const foilsReportService = reportsService.foils;
export const embossReportService = reportsService.emboss;
export const dieDrawingReportService = reportsService.dieDrawing;
export const printingPlateReportService = reportsService.printingPlate;
export const coatingPlateReportService = reportsService.coatingPlate;
export const pendingQtyReportService = reportsService.pendingQty;
export const auditLogsService = reportsService.auditLogs;
export const dashboardService = reportsService.dashboard;

export default reportsService;
