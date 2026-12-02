/**
 * Master Data Service
 * Handles master data entities: Client, Vendor, Supplier, Product, Category,
 * Department, Designation, GST, Countries
 * Replaces: clientApiAdapter, vendorApiAdapter, supplierApiAdapter, productApiAdapter,
 *           categoryApiAdapter, departmentApiAdapter, designationApiAdapter, gstApiAdapter,
 *           countriesApiAdapter
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

// Helper to create standard CRUD methods for an entity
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

export const masterService = {
  // ==================== CLIENT ====================
  client: {
    ...createEntityMethods(ENDPOINTS.CLIENT),

    /**
     * Get all clients with custom params support
     * @param {string} params - Query string (e.g., "?status=1&limit=100")
     * @returns {Promise<Object>} List of clients
     */
    getAllWithParams: async (params = '') => {
      return apiClient.get(`${ENDPOINTS.CLIENT.LIST}${params}`);
    },
    getNextCode: async () => apiClient.get(`${ENDPOINTS.CLIENT.LIST}/next-code`),
  },

  // ==================== VENDOR ====================
  vendor: {
    ...createEntityMethods(ENDPOINTS.VENDOR),

    /**
     * Get all vendors with custom params support
     * @param {string} params - Query string
     * @returns {Promise<Object>} List of vendors
     */
    getAllWithParams: async (params = '') => {
      return apiClient.get(`${ENDPOINTS.VENDOR.LIST}${params}`);
    },
    getNextCode: async () => apiClient.get(`${ENDPOINTS.VENDOR.LIST}/next-code`),
  },

  // ==================== SUPPLIER ====================
  supplier: {
    ...createEntityMethods(ENDPOINTS.SUPPLIER),

    /**
     * Get all suppliers with custom params support
     * @param {string} params - Query string
     * @returns {Promise<Object>} List of suppliers
     */
    getAllWithParams: async (params = '') => {
      return apiClient.get(`${ENDPOINTS.SUPPLIER.LIST}${params}`);
    },

    /**
     * Suppliers that look like this one: { blocking: [...same GST], warnings: [...PAN / name / phone / email] }
     * @param {Object} data - supplier fields (+ excludeId when editing)
     */
    checkDuplicates: async (data) => {
      return apiClient.post(`${ENDPOINTS.SUPPLIER.LIST}/check-duplicates`, data);
    },

    /**
     * Get suppliers filtered by item types
     * @param {string} itemTypes - Comma-separated item types (e.g., "paper,ink")
     * @returns {Promise<Object>} List of suppliers matching the item types
     */
    getByItemTypes: async (itemTypes) => {
      const queryString = itemTypes ? `?itemTypes=${itemTypes}&status=1` : '?status=1';
      return apiClient.get(`${ENDPOINTS.SUPPLIER.LIST}/by-item-types${queryString}`);
    },
    getNextCode: async () => apiClient.get(`${ENDPOINTS.SUPPLIER.LIST}/next-code`),
  },

  // ==================== PRODUCT ====================
  product: {
    ...createEntityMethods(ENDPOINTS.PRODUCT),

    /**
     * Get products by category
     * @param {string} categoryId - Category ID
     * @returns {Promise<Object>} List of products in category
     */
    getByCategory: async (categoryId) => {
      const queryString = buildQueryParams({ category: categoryId });
      return apiClient.get(`${ENDPOINTS.PRODUCT.LIST}${queryString}`);
    },
    getNextCode: async (category = '') => apiClient.get(`${ENDPOINTS.PRODUCT.LIST}/next-code${category ? `?category=${category}` : ''}`),
  },

  // ==================== CATEGORY ====================
  category: {
    ...createEntityMethods(ENDPOINTS.CATEGORY),
    // The code a new category of this name gets, with the prefix the screens show it with (the server's)
    getNextCode: async (name = '') => apiClient.get(`${ENDPOINTS.CATEGORY.LIST}/next-code?name=${encodeURIComponent(name)}`),
  },

  // ==================== DEPARTMENT ====================
  department: createEntityMethods(ENDPOINTS.DEPARTMENT),

  // ==================== DESIGNATION ====================
  designation: createEntityMethods(ENDPOINTS.DESIGNATION),

  // ==================== GST ====================
  gst: {
    ...createEntityMethods(ENDPOINTS.GST),
    /**
     * Get CAPTCHA for GST verification
     * @returns {Promise<Object>} Captcha image data
     */
    getCaptcha: async () => apiClient.get('/gst/getCaptcha'),
    /**
     * Verify GST number and get details
     * @param {Object} data - { gstNo, captcha, ... }
     * @returns {Promise<Object>} GST details
     */
    getGSTDetails: async (data) => apiClient.post('/gst/getGSTDetails', data),
  },

  // ==================== COUNTRIES/LOCATIONS ====================
  // Countries, India's states and the cities already used come from the platform (robustness check 2026-11-03: the
  // browser called countriesnow.space, which failed when that site did not answer or refused the call)
  location: {
    _countriesCache: null,
    _statesCacheByCountryIso2: {},

    /**
     * Get all countries (name + iso2)
     * @returns {Promise<Object>} List of countries: [{ name, iso2 }]
     */
    getCountries: async () => {
      try {
        if (Array.isArray(masterService.location._countriesCache)) {
          return { data: masterService.location._countriesCache, status: true };
        }
        const response = await apiClient.get('/location/countries');
        if (!response?.status || !Array.isArray(response.data)) return { data: null, status: false, message: response?.message || 'Failed to fetch countries.' };
        masterService.location._countriesCache = response.data;
        return { data: response.data, status: true };
      } catch (error) {
        console.warn('getCountries:', error?.message || error);
        return { data: null, status: false, message: error?.message || 'Something went wrong.' };
      }
    },

    /**
     * Get states by country ISO2 code
     * @param {string} countryIso - Country ISO2 code (e.g., 'IN')
     * @returns {Promise<Object>} List of states: [{ name, iso2 }]
     */
    getStates: async (countryIso) => {
      try {
        const iso2 = (countryIso || '').toUpperCase();
        const cached = masterService.location._statesCacheByCountryIso2?.[iso2];
        if (Array.isArray(cached)) return { data: cached, status: true };
        const response = await apiClient.get(`/location/states/${encodeURIComponent(iso2)}`);
        if (!response?.status || !Array.isArray(response.data)) return { data: null, status: false, message: response?.message || 'Failed to fetch states.' };
        masterService.location._statesCacheByCountryIso2[iso2] = response.data;
        return { data: response.data, status: true };
      } catch (error) {
        console.warn('getStates:', error?.message || error);
        return { data: null, status: false, message: error?.message || 'Something went wrong.' };
      }
    },

    /**
     * Get cities by country ISO2 and state code: the cities the factory's clients and suppliers already have there (a
     * new one is typed in the box)
     * @param {string} countryIso - Country ISO2 code (e.g., 'IN')
     * @param {string} stateIso - State code (e.g., 'GJ')
     * @returns {Promise<Object>} List of cities: [{ id, name }]
     */
    getCities: async (countryIso, stateIso) => {
      try {
        const iso2 = (countryIso || '').toUpperCase();
        const stateCode = (stateIso || '').toUpperCase();
        if (!iso2 || !stateCode) return { data: [], status: false, message: 'Please select a valid country and state.' };
        const response = await apiClient.get(`/location/cities/${encodeURIComponent(iso2)}/${encodeURIComponent(stateCode)}`);
        if (!response?.status || !Array.isArray(response.data)) return { data: null, status: false, message: response?.message || 'Failed to fetch cities.' };
        return { data: response.data, status: true };
      } catch (error) {
        console.warn('getCities:', error?.message || error);
        return { data: null, status: false, message: error?.message || 'Something went wrong.' };
      }
    },

    getPincodeDetails: async (pincode) => {
      try {
        const cleanPin = String(pincode || '').trim();
        if (!/^\d{6}$/.test(cleanPin)) {
          return { status: false, message: 'Please enter a valid 6-digit Pincode.' };
        }

        const response = await apiClient.get(`/location/pincode/${cleanPin}`);
        if (response && response.status && response.data) {
          const resData = response.data;
          if (resData.found) {
            return {
              status: true,
              data: {
                found: true,
                state: resData.state || '',
                district: resData.district || '',
                city: resData.city || '',
                cities: Array.isArray(resData.cities) ? resData.cities : [],
                source: resData.source,
                pincode: cleanPin,
              },
            };
          } else {
            return {
              status: false,
              data: {
                found: false,
                reason: resData.reason || 'not_found',
                pincode: cleanPin,
              },
              message: resData.reason === 'error'
                ? 'Pincode service temporarily unreachable.'
                : 'Pincode not found in postal database.',
            };
          }
        }

        return {
          status: false,
          data: { found: false, reason: 'error', pincode: cleanPin },
          message: 'Failed to retrieve pincode details from server.',
        };
      } catch (error) {
        console.error('getPincodeDetails error:', error);
        return {
          status: false,
          data: { found: false, reason: 'error', pincode },
          message: error?.message || 'Failed to fetch Pincode details.',
        };
      }
    },
  },
};

// Export individual entity services for convenience
export const clientService = masterService.client;
export const vendorService = masterService.vendor;
export const supplierService = masterService.supplier;
export const productService = masterService.product;
export const categoryService = masterService.category;
export const departmentService = masterService.department;
export const designationService = masterService.designation;
export const gstService = masterService.gst;
export const locationService = masterService.location;

export default masterService;
