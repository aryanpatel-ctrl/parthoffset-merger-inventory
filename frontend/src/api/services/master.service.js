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
  category: createEntityMethods(ENDPOINTS.CATEGORY),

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
  // Uses external API: https://countriesnow.space/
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

        const response = await fetch('https://countriesnow.space/api/v0.1/countries/iso');
        const payload = await response.json();
        if (!response.ok || payload?.error) {
          return { data: null, status: false, message: payload?.msg || 'Failed to fetch countries.' };
        }

        const list = Array.isArray(payload?.data) ? payload.data : [];
        const normalized = list
          .filter((c) => c?.name && (c?.Iso2 || c?.iso2))
          .map((c) => ({ name: c.name, iso2: (c.Iso2 || c.iso2 || '').toUpperCase() }));

        masterService.location._countriesCache = normalized;
        return { data: normalized, status: true };
      } catch (error) {
        console.error('getCountries error:', error);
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

        const countriesRes = await masterService.location.getCountries();
        const countryName =
          countriesRes.status
            ? countriesRes.data.find((c) => c.iso2 === iso2)?.name
            : null;

        const response = await fetch('https://countriesnow.space/api/v0.1/countries/states', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ country: countryName || iso2 }),
        });
        const payload = await response.json();
        if (!response.ok || payload?.error) {
          return { data: null, status: false, message: payload?.msg || 'Failed to fetch states.' };
        }

        const states = Array.isArray(payload?.data?.states) ? payload.data.states : [];
        const normalized = states
          .filter((s) => s?.name && (s?.state_code || s?.iso2))
          .map((s) => ({ name: s.name, iso2: (s.state_code || s.iso2 || '').toUpperCase() }));

        masterService.location._statesCacheByCountryIso2[iso2] = normalized;
        return { data: normalized, status: true };
      } catch (error) {
        console.error('getStates error:', error);
        return { data: null, status: false, message: error?.message || 'Something went wrong.' };
      }
    },

    /**
     * Get cities by country ISO2 and state code
     * @param {string} countryIso - Country ISO2 code (e.g., 'IN')
     * @param {string} stateIso - State code (e.g., 'GJ')
     * @returns {Promise<Object>} List of cities: [{ id, name }]
     */
    getCities: async (countryIso, stateIso) => {
      try {
        const iso2 = (countryIso || '').toUpperCase();
        const stateCode = (stateIso || '').toUpperCase();

        const countriesRes = await masterService.location.getCountries();
        const countryName =
          countriesRes.status
            ? countriesRes.data.find((c) => c.iso2 === iso2)?.name
            : null;

        const statesRes = await masterService.location.getStates(iso2);
        const stateName =
          statesRes.status
            ? statesRes.data.find((s) => s.iso2 === stateCode)?.name
            : null;

        if (!countryName || !stateName) {
          return { data: [], status: false, message: 'Please select a valid country and state.' };
        }

        const response = await fetch('https://countriesnow.space/api/v0.1/countries/state/cities', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ country: countryName, state: stateName }),
        });
        const payload = await response.json();
        if (!response.ok || payload?.error) {
          return { data: null, status: false, message: payload?.msg || 'Failed to fetch cities.' };
        }

        const cities = Array.isArray(payload?.data) ? payload.data : [];

        const seenCities = new Map();
        const result = [];

        cities
          .filter((c) => typeof c === 'string' && c.trim().length > 0)
          .forEach((name) => {
            const trimmed = name.trim();
            // Decompose Unicode (NFD) and strip combining diacritical marks (U+0300–U+036F)
            // also normalize common transliteration differences (like ahmad -> ahmed)
            let key = trimmed
              .normalize('NFD')
              .replace(/[\u0300-\u036f]/g, '')
              .toLowerCase()
              .replace(/ahmad/g, 'ahmed');

            if (!seenCities.has(key)) {
              seenCities.set(key, result.length);
              result.push({ id: trimmed, name: trimmed });
            } else {
              const existingIdx = seenCities.get(key);
              const existingName = result[existingIdx].name;

              const existingClean = existingName.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
              const currentClean = trimmed.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

              const existingHasDiacritics = existingName !== existingClean;
              const currentHasDiacritics = trimmed !== currentClean;

              if (existingHasDiacritics && !currentHasDiacritics) {
                // Prefer clean ASCII spelling over diacritics
                result[existingIdx] = { id: trimmed, name: trimmed };
              } else if (!existingHasDiacritics && !currentHasDiacritics) {
                // If neither has diacritics, prefer standard "Ahmed" over "Ahmad" transliteration
                const existingIsAhmad = existingClean.toLowerCase().includes('ahmad');
                const currentIsAhmed = currentClean.toLowerCase().includes('ahmed');
                if (existingIsAhmad && currentIsAhmed) {
                  result[existingIdx] = { id: trimmed, name: trimmed };
                }
              }
            }
          });

        const normalized = result;

        return { data: normalized, status: true };
      } catch (error) {
        console.error('getCities error:', error);
        return { data: null, status: false, message: error?.message || 'Something went wrong.' };
      }
    },

    /**
     * Get location details (State, District, Cities) by Pincode from Indian Postal / Data.gov.in service
     * @param {string} pincode - 6 digit Indian pincode
     * @returns {Promise<Object>} { status: boolean, data: { state, district, cities }, message?: string }
     */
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
