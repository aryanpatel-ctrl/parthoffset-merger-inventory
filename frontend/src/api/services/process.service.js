/**
 * Process Approval Service
 * Handles process approval entities: Foils, Emboss, Die Drawing, Printing Plate,
 * Coating Plate, Foils Block, Emboss Block, Offset Die
 * Replaces: foilsApiAdapter, embossApiAdapter, dieDrawingApiAdapter,
 *           printingPlateAdapter, coatingPlateApiAdapter, foilsBlockApiAdapter,
 *           embossBlockApiAdapter, offsetDieAdapter
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

// Helper to create standard CRUD methods for an entity
const createEntityMethods = (endpoints) => ({
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${endpoints.LIST}${queryString}`);
  },
  getAllWithParams: async (params = '') => {
    return apiClient.get(`${endpoints.LIST}${params}`);
  },
  getById: async (id) => apiClient.get(endpoints.DETAIL(id)),
  create: async (data) => apiClient.post(endpoints.CREATE, data),
  update: async (id, data) => apiClient.put(endpoints.UPDATE(id), data),
  delete: async (id) => apiClient.delete(endpoints.DELETE(id)),
});

export const processService = {
  // ==================== FOILS (Process Approval) ====================
  foils: {
    ...createEntityMethods(ENDPOINTS.FOILS),

    /**
     * Get foils by job sheet
     * @param {string} jobSheetId - Job sheet preparation ID
     * @returns {Promise<Object>} List of foils for the job sheet
     */
    getByJobSheet: async (jobSheetId) => {
      const queryString = buildQueryParams({ jobSheetPreparation: jobSheetId });
      return apiClient.get(`${ENDPOINTS.FOILS.LIST}${queryString}`);
    },

    /**
     * Send plate to vendor
     * @param {string} id - Foils ID
     * @param {Object} payload - Data with requirements, emails, and file
     * @returns {Promise<Object>} Updated foils
     */
    sendPlate: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.FOILS.DETAIL(id)}/send-plate`, payload);
    },
  },

  // ==================== EMBOSS (Process Approval) ====================
  emboss: {
    ...createEntityMethods(ENDPOINTS.EMBOSS),

    /**
     * Get emboss by job sheet
     * @param {string} jobSheetId - Job sheet preparation ID
     * @returns {Promise<Object>} List of emboss for the job sheet
     */
    getByJobSheet: async (jobSheetId) => {
      const queryString = buildQueryParams({ jobSheetPreparation: jobSheetId });
      return apiClient.get(`${ENDPOINTS.EMBOSS.LIST}${queryString}`);
    },

    /**
     * Send plate to vendor
     * @param {string} id - Emboss ID
     * @param {Object} payload - Data with requirements, emails, and file
     * @returns {Promise<Object>} Updated emboss
     */
    sendPlate: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.EMBOSS.DETAIL(id)}/send-plate`, payload);
    },
  },

  // ==================== DIE DRAWING (Process Approval) ====================
  dieDrawing: {
    ...createEntityMethods(ENDPOINTS.DIE_DRAWING),

    /**
     * Get die drawings by job sheet
     * @param {string} jobSheetId - Job sheet preparation ID
     * @returns {Promise<Object>} List of die drawings for the job sheet
     */
    getByJobSheet: async (jobSheetId) => {
      const queryString = buildQueryParams({ jobSheetPreparation: jobSheetId });
      return apiClient.get(`${ENDPOINTS.DIE_DRAWING.LIST}${queryString}`);
    },

    /**
     * Send plate to vendor
     * @param {string} id - Die drawing ID
     * @param {FormData} formData - Form data with requirements, emails, and file
     * @returns {Promise<Object>} Updated die drawing
     */
    sendPlate: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.DIE_DRAWING.DETAIL(id)}/send-plate`, payload);
    },

    /**
     * Designer review action
     * @param {string} id - Die drawing ID
     * @param {Object} payload - { action, comments }
     * @returns {Promise<Object>} Updated die drawing
     */
    designerAction: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.DIE_DRAWING.DETAIL(id)}/designer-action`, payload);
    },
  },

  // ==================== PRINTING PLATE (Process Approval) ====================
  printingPlate: {
    ...createEntityMethods(ENDPOINTS.PRINTING_PLATE),

    /**
     * Get printing plates by job sheet
     * @param {string} jobSheetId - Job sheet preparation ID
     * @returns {Promise<Object>} List of printing plates for the job sheet
     */
    getByJobSheet: async (jobSheetId) => {
      const queryString = buildQueryParams({ jobSheetPreparation: jobSheetId });
      return apiClient.get(`${ENDPOINTS.PRINTING_PLATE.LIST}${queryString}`);
    },

    /**
     * Send plate to vendor
     * @param {string} id - Printing Plate ID
     * @param {Object} payload - Data with requirements, emails, and file
     * @returns {Promise<Object>} Updated printing plate
     */
    sendPlate: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.PRINTING_PLATE.DETAIL(id)}/send-plate`, payload);
    },
  },

  // ==================== COATING PLATE (Process Approval) ====================
  coatingPlate: {
    ...createEntityMethods(ENDPOINTS.COATING_PLATE),

    /**
     * Get coating plates by job sheet
     * @param {string} jobSheetId - Job sheet preparation ID
     * @returns {Promise<Object>} List of coating plates for the job sheet
     */
    getByJobSheet: async (jobSheetId) => {
      const queryString = buildQueryParams({ jobSheetPreparation: jobSheetId });
      return apiClient.get(`${ENDPOINTS.COATING_PLATE.LIST}${queryString}`);
    },

    /**
     * Send plate to vendor
     * @param {string} id - Coating Plate ID
     * @param {Object} payload - Data with requirements, emails, and file
     * @returns {Promise<Object>} Updated coating plate
     */
    sendPlate: async (id, payload) => {
      return apiClient.post(`${ENDPOINTS.COATING_PLATE.DETAIL(id)}/send-plate`, payload);
    },
  },

  // ==================== FOILS BLOCK (Master Data) ====================
  foilsBlock: createEntityMethods(ENDPOINTS.FOILS_BLOCK),

  // ==================== EMBOSS BLOCK (Master Data) ====================
  embossBlock: createEntityMethods(ENDPOINTS.EMBOSS_BLOCK),

  // ==================== OFFSET DIE (Master Data) ====================
  offsetDie: createEntityMethods(ENDPOINTS.OFFSET_DIE),
};

// Export individual services for convenience
export const foilsService = processService.foils;
export const embossService = processService.emboss;
export const dieDrawingService = processService.dieDrawing;
export const printingPlateService = processService.printingPlate;
export const coatingPlateService = processService.coatingPlate;
export const foilsBlockService = processService.foilsBlock;
export const embossBlockService = processService.embossBlock;
export const offsetDieService = processService.offsetDie;

export default processService;
