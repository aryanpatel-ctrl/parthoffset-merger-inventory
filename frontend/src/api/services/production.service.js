/**
 * Production Service
 * Handles production workflow: Art Work, Job Sheet Preparation, Job Card Scheduling
 * Replaces: artWorkApiAdapter, jobSheetApiAdapter, jobCardGenerateApiAdapter
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';





export const productionService = {
  // ==================== ART WORK ====================
  artWork: {
    /**
     * Get all art works with pagination
     * @param {Object} params - Query parameters
     * @returns {Promise<Object>} List of art works
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.ART_WORK.LIST}${queryString}`);
    },

    /**
     * Get art work by ID
     * @param {string} id - Art work ID
     * @returns {Promise<Object>} Art work details
     */
    getById: async (id) => {
      return apiClient.get(ENDPOINTS.ART_WORK.DETAIL(id));
    },

    /**
     * Create new art work
     * @param {Object} data - Art work data
     * @returns {Promise<Object>} Created art work
     */
    create: async (data) => {
      return apiClient.post(ENDPOINTS.ART_WORK.CREATE, data);
    },

    /**
     * Update existing art work
     * @param {string} id - Art work ID
     * @param {Object} data - Updated art work data
     * @returns {Promise<Object>} Updated art work
     */
    update: async (id, data) => {
      return apiClient.put(ENDPOINTS.ART_WORK.UPDATE(id), data);
    },

    /**
     * Delete art work
     * @param {string} id - Art work ID
     * @returns {Promise<Object>} Delete response
     */
    delete: async (id) => {
      return apiClient.delete(ENDPOINTS.ART_WORK.DELETE(id));
    },

    /**
     * Get art works by sales order
     * @param {string} salesOrderId - Sales order booking ID
     * @returns {Promise<Object>} List of art works for the sales order
     */
    getBySalesOrder: async (salesOrderId) => {
      const queryString = buildQueryParams({ salesOrderBooking: salesOrderId });
      return apiClient.get(`${ENDPOINTS.ART_WORK.LIST}${queryString}`);
    },

    /**
     * Check if artwork number already exists
     * @param {string} artWorkNumber - Artwork number to check
     * @param {string} excludeId - ID to exclude (for edit mode)
     * @returns {Promise<boolean>} True if exists, false otherwise
     */
    checkArtWorkNumberExists: async (artWorkNumber, excludeId = null, isRepeat = false) => {
      if (isRepeat || !artWorkNumber || !String(artWorkNumber).trim()) {
        return false;
      }
      try {
        const queryString = buildQueryParams({
          artWorkNumber: String(artWorkNumber).trim(),
          excludeId: excludeId || undefined,
          isRepeat: isRepeat ? "true" : "false",
        });
        const response = await apiClient.get(`${ENDPOINTS.ART_WORK.LIST}/check-number-exists${queryString}`);
        if (response?.data?.exists !== undefined) {
          return response.data.exists;
        }
        return response?.exists || false;
      } catch (error) {
        console.error("Error checking artwork number:", error);
        return false;
      }
    },

    /**
     * Send Google Drive links to client email
     * @param {string} id - Art work ID
     * @param {string[]} googleDriveLinks - The links to send
     * @returns {Promise<Object>} Response from server
     */
    sendGoogleDriveLinks: async (id, googleDriveLinks, designerName = "", email = "", artWorkNumber = "", artworkPages = [], viewerEmails = [], isAttachmentRequired = false) => {
      return apiClient.post(`${ENDPOINTS.ART_WORK.DETAIL(id)}/send-link`, { googleDriveLinks, designerName, email, artWorkNumber, artworkPages, viewerEmails, isAttachmentRequired });
    },

    /**
     * Send Reminder email for Artwork approval
     * @param {string} id - Art work ID
     * @param {number} reminderNumber - Reminder number (1 to 5)
     * @returns {Promise<Object>} Response from server
     */
    sendReminder: async (id, payload) => {
      const body = typeof payload === "object" ? payload : { reminderNumber: payload };
      return apiClient.post(`${ENDPOINTS.ART_WORK.DETAIL(id)}/send-reminder`, body);
    },

    /**
     * Sync files from Google Drive without sending email
     * @param {string} id - Art work ID
     * @param {string[]} googleDriveLinks - The links to sync
     * @returns {Promise<Object>} Response from server
     */
    syncGoogleDriveLinks: async (id, googleDriveLinks) => {
      return apiClient.post(`${ENDPOINTS.ART_WORK.DETAIL(id)}/sync-links`, { googleDriveLinks });
    },

    /**
     * Revert approved artwork back to Approval Pending
     * @param {string} id - Art work ID
     * @returns {Promise<Object>} Response from server
     */
    revertApproval: async (id) => {
      return apiClient.post(`${ENDPOINTS.ART_WORK.DETAIL(id)}/revert-approval`);
    },

    /**
     * Cancel approval of an artwork (Admin / Super Admin)
     * @param {string} id - Art work ID
     * @param {Object} payload - { reasons, otherReason }
     * @returns {Promise<Object>} Updated art work
     */
    cancelApproval: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.ART_WORK.DETAIL(id)}/cancel-approval`, payload);
    },
    
    /**
     * Delete the last version of an artwork
     * @param {string} id - Art work ID
     * @returns {Promise<Object>} Updated art work
     */
    deleteVersion: async (id) => {
      return apiClient.delete(`${ENDPOINTS.ART_WORK.DETAIL(id)}/version`);
    },
      /**
     * Optimized paginated endpoint for Job Sheet Preparation "Select Artwork Batches" modal.
     * Server-side filters, population, pending-qty calculation.
     * Sub-second response on 30 records per page.
     * @param {Object} params - { categoryIds, paperTypeIds, selectedArtworkIds, search, page, limit }
     * @returns {Promise<{ data: Array, pagination: Object }>}
     */
    getBatchesForJobSheet: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.ART_WORK.BATCHES_FOR_JOB_SHEET}${queryString}`);
    },
  },

  // ==================== JOB SHEET PREPARATION ====================
  jobSheet: {
    /**
     * Get all job sheets with pagination
     * @param {Object} params - Query parameters
     * @returns {Promise<Object>} List of job sheets
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.JOB_SHEET_PREPARATION.LIST}${queryString}`);
    },

    /**
     * Get job sheet by ID
     * @param {string} id - Job sheet ID
     * @returns {Promise<Object>} Job sheet details
     */
    getById: async (id) => {
      return apiClient.get(ENDPOINTS.JOB_SHEET_PREPARATION.DETAIL(id));
    },

    /**
     * Create new job sheet
     * @param {Object} data - Job sheet data
     * @returns {Promise<Object>} Created job sheet
     */
    create: async (data) => {
      return apiClient.post(ENDPOINTS.JOB_SHEET_PREPARATION.CREATE, data);
    },

    /**
     * Update existing job sheet
     * @param {string} id - Job sheet ID
     * @param {Object} data - Updated job sheet data
     * @returns {Promise<Object>} Updated job sheet
     */
    update: async (id, data) => {
      return apiClient.put(ENDPOINTS.JOB_SHEET_PREPARATION.UPDATE(id), data);
    },

    /**
     * Delete job sheet
     * @param {string} id - Job sheet ID
     * @returns {Promise<Object>} Delete response
     */
    delete: async (id) => {
      return apiClient.delete(ENDPOINTS.JOB_SHEET_PREPARATION.DELETE(id));
    },

    /**
     * Get job sheets by art work
     * @param {string} artWorkId - Art work ID
     * @returns {Promise<Object>} List of job sheets for the art work
     */
    getByArtWork: async (artWorkId) => {
      const queryString = buildQueryParams({ artWork: artWorkId });
      return apiClient.get(`${ENDPOINTS.JOB_SHEET_PREPARATION.LIST}${queryString}`);
    },

    /**
     * Create job card from job sheet
     * @param {string} id - Job sheet ID
     * @returns {Promise<Object>} Created job card
     */
    createJobCardFromSheet: async (id) => {
      return apiClient.post(`/job-sheet-preparation/create-job-card/${id}`, {});
    },

    /**
     * Send job sheet to process approval (foils or emboss)
     * @param {string} id - Job sheet ID
     * @param {string} processType - 'foils' or 'emboss'
     * @returns {Promise<Object>} Process approval response
     */
    sendToProcessApproval: async (id, processType) => {
      return apiClient.post(`/job-sheet-preparation/send-to-process-approval/${id}`, { processType });
    },
  },

  // ==================== JOB CARD GENERATE ====================
  jobCard: {
    /**
     * Get all job cards with pagination
     * @param {Object} params - Query parameters
     * @returns {Promise<Object>} List of job cards
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.JOB_CARD_GENERATE.LIST}${queryString}`);
    },

    /**
     * Get job card by ID
     * @param {string} id - Job card ID
     * @param {Object} options - Optional parameters (populate, join)
     * @returns {Promise<Object>} Job card details
     */
    getById: async (id, options = {}) => {
      let url = ENDPOINTS.JOB_CARD_GENERATE.DETAIL(id);
      const params = new URLSearchParams();

      if (options.populate) {
        params.append('populate', JSON.stringify(options.populate));
      }
      if (options.join) {
        params.append('join', options.join);
      }

      const queryString = params.toString();
      if (queryString) {
        url += `?${queryString}`;
      }

      return apiClient.get(url);
    },

    /**
     * Create new job card
     * @param {Object} data - Job card data
     * @returns {Promise<Object>} Created job card
     */
    create: async (data) => {
      return apiClient.post(ENDPOINTS.JOB_CARD_GENERATE.CREATE, data);
    },

    /**
     * Update existing job card
     * @param {string} id - Job card ID
     * @param {Object} data - Updated job card data
     * @returns {Promise<Object>} Updated job card
     */
    update: async (id, data) => {
      return apiClient.put(ENDPOINTS.JOB_CARD_GENERATE.UPDATE(id), data);
    },

    /**
     * Delete job card
     * @param {string} id - Job card ID
     * @returns {Promise<Object>} Delete response
     */
    delete: async (id) => {
      return apiClient.delete(ENDPOINTS.JOB_CARD_GENERATE.DELETE(id));
    },

    /**
     * Get job cards by job sheet
     * @param {string} jobSheetId - Job sheet ID
     * @returns {Promise<Object>} List of job cards for the job sheet
     */
    getByJobSheet: async (jobSheetId) => {
      const queryString = buildQueryParams({ jobSheetPreparation: jobSheetId });
      return apiClient.get(`${ENDPOINTS.JOB_CARD_GENERATE.LIST}${queryString}`);
    },

    /**
     * Verify stock for a job card (Store Manager action) - Manual
     * @param {string} id - Job card ID
     * @param {Object} data - { jobCardStatus, stockRemarks, shortfallItems }
     * @returns {Promise<Object>} Updated job card
     */
    verifyStock: async (id, data) => {
      return apiClient.put(ENDPOINTS.JOB_CARD_GENERATE.VERIFY_STOCK(id), data);
    },

    /**
     * Auto-verify stock for a job card - Checks actual InventoryStock
     * @param {string} id - Job card ID
     * @returns {Promise<Object>} Verification result with updated shortfall items
     */
    autoVerifyStock: async (id, data = {}) => {
      return apiClient.put(ENDPOINTS.JOB_CARD_GENERATE.AUTO_VERIFY_STOCK(id), data);
    },

    /**
     * Mark a job card complete (only from Stock Available; the status is not editable through update)
     * @param {string} id - Job card ID
     * @returns {Promise<Object>} Updated job card
     */
    complete: async (id) => {
      return apiClient.put(`${ENDPOINTS.JOB_CARD_GENERATE.DETAIL(id)}/complete`);
    },

    /**
     * Get stock status statistics
     * @returns {Promise<Object>} Stock stats counts
     */
    getStockStats: async () => {
      return apiClient.get(ENDPOINTS.JOB_CARD_GENERATE.STOCK_STATS);
    },

    /**
     * Get full details of a job card including all related documents
     * MRs, POs, GRNs, Material Issues, Financials, Progress
     * @param {string} id - Job card ID
     * @returns {Promise<Object>} Full job card details with all related data
     */
    getFullDetails: async (id) => {
      return apiClient.get(ENDPOINTS.JOB_CARD_GENERATE.FULL_DETAILS(id));
    },
  },
};

// Export individual services for convenience
export const artWorkService = productionService.artWork;
export const jobSheetService = productionService.jobSheet;
export const jobCardService = productionService.jobCard;

export default productionService;
