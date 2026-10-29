//dispatch.service.js//


/**
 * Dispatch Service
 * Handles delivery challan and dispatch records CRUD.
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

const createEntityMethods = (endpoints) => ({
  getAll: async (params = {}) => {
    const queryString = buildQueryParams(params);
    return apiClient.get(`${endpoints.LIST}${queryString}`);
  },
  getById: async (id) => apiClient.get(endpoints.DETAIL(id)),
  create: async (data) => apiClient.post(endpoints.CREATE, data),
  update: async (id, data) => apiClient.put(endpoints.UPDATE(id), data),
  delete: async (id) => apiClient.delete(endpoints.DELETE(id)),
});

export const dispatchService = {
  ...createEntityMethods(ENDPOINTS.DISPATCH),
};

export default dispatchService;
