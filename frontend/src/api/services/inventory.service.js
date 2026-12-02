/**
 * Inventory Service
 * Handles inventory items: Paper, Paper Type, Ink & Chemical, Machine,
 * Binding, Coating, Lamination, Pesting
 * Replaces: paperApiAdapter, paperTypeApiAdapter, inkAndChemicalApiAdapter,
 *           machineApiAdapter, bindingApiAdapter, coatingApiAdapter,
 *           laminationApiAdapter, pestingApiAdapter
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

export const inventoryService = {
  // ==================== PAPER ====================
  paper: {
    ...createEntityMethods(ENDPOINTS.PAPER),

    /**
     * Get papers by type
     * @param {string} paperTypeId - Paper type ID
     * @returns {Promise<Object>} List of papers
     */
    getByType: async (paperTypeId) => {
      const queryString = buildQueryParams({ paperType: paperTypeId });
      return apiClient.get(`${ENDPOINTS.PAPER.LIST}${queryString}`);
    },
  },

  // ==================== PAPER TYPE ====================
  paperType: {
    ...createEntityMethods(ENDPOINTS.PAPER_TYPE),
    // The code a new paper type of this name gets, with the prefix the screens show it with (the server's)
    getNextCode: async (name = '') => apiClient.get(`${ENDPOINTS.PAPER_TYPE.LIST}/next-code?name=${encodeURIComponent(name)}`),
  },

  // ==================== INK AND CHEMICAL ====================
  inkAndChemical: createEntityMethods(ENDPOINTS.INK_AND_CHEMICAL),

  // ==================== MACHINE ====================
  machine: {
    ...createEntityMethods(ENDPOINTS.MACHINE),

    /**
     * Get machines by type/category
     * @param {string} type - Machine type
     * @returns {Promise<Object>} List of machines
     */
    getByType: async (type) => {
      const queryString = buildQueryParams({ type });
      return apiClient.get(`${ENDPOINTS.MACHINE.LIST}${queryString}`);
    },
  },

  // ==================== BINDING ====================
  binding: createEntityMethods(ENDPOINTS.BINDING),

  // ==================== COATING ====================
  coating: createEntityMethods(ENDPOINTS.COATING),

  // ==================== LAMINATION ====================
  lamination: createEntityMethods(ENDPOINTS.LAMINATION),

  // ==================== PESTING ====================
  pesting: createEntityMethods(ENDPOINTS.PESTING),
};

// Export individual services for convenience
export const paperService = inventoryService.paper;
export const paperTypeService = inventoryService.paperType;
export const inkAndChemicalService = inventoryService.inkAndChemical;
export const machineService = inventoryService.machine;
export const bindingService = inventoryService.binding;
export const coatingService = inventoryService.coating;
export const laminationService = inventoryService.lamination;
export const pestingService = inventoryService.pesting;

export default inventoryService;
