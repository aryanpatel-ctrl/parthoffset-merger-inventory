/**
 * Order Service
 * Handles order-related operations: Order Received, Sales Order Booking, Order Mode
 * Replaces: orderReceivedApiAdapter, salesOrderBookingApiAdapter, orderModeApiAdapter
 */

import apiClient from '../client';
import { ENDPOINTS, buildQueryParams } from '../endpoints';

export const orderService = {
  // ==================== ORDER RECEIVED ====================
  orderReceived: {
    /**
     * Get all orders with pagination
     * @param {Object} params - Query parameters
     * @returns {Promise<Object>} List of orders
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.ORDER_RECEIVED.LIST}${queryString}`);
    },

    /**
     * Get order by ID
     * @param {string} id - Order ID
     * @returns {Promise<Object>} Order details
     */
    getById: async (id) => {
      const cleanId = typeof id === 'string' ? id.trim() : id;
      return apiClient.get(ENDPOINTS.ORDER_RECEIVED.DETAIL(cleanId));
    },

    /**
     * Create new order
     * @param {Object} data - Order data
     * @returns {Promise<Object>} Created order
     */
    create: async (data) => {
      return apiClient.post(ENDPOINTS.ORDER_RECEIVED.CREATE, data);
    },

    /**
     * Update existing order
     * @param {string} id - Order ID
     * @param {Object} data - Updated order data
     * @returns {Promise<Object>} Updated order
     */
    update: async (id, data) => {
      return apiClient.put(ENDPOINTS.ORDER_RECEIVED.UPDATE(id), data);
    },

    /**
     * Delete order
     * @param {string} id - Order ID
     * @returns {Promise<Object>} Delete response
     */
    delete: async (id) => {
      return apiClient.delete(ENDPOINTS.ORDER_RECEIVED.DELETE(id));
    },

    /**
     * Get orders by client
     * @param {string} clientId - Client ID
     * @returns {Promise<Object>} List of client's orders
     */
    getByClient: async (clientId) => {
      const queryString = buildQueryParams({ client: clientId });
      return apiClient.get(`${ENDPOINTS.ORDER_RECEIVED.LIST}${queryString}`);
    },
  },

  // ==================== SALES ORDER BOOKING ====================
  salesOrderBooking: {
    /**
     * Get all sales orders with pagination
     * @param {Object} params - Query parameters
     * @returns {Promise<Object>} List of sales orders
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.SALES_ORDER_BOOKING.LIST}${queryString}`);
    },

    /**
     * Get sales order by ID
     * @param {string} id - Sales order ID
     * @returns {Promise<Object>} Sales order details
     */
    getById: async (id) => {
      return apiClient.get(ENDPOINTS.SALES_ORDER_BOOKING.DETAIL(id));
    },

    /**
     * Create new sales order
     * @param {Object} data - Sales order data
     * @returns {Promise<Object>} Created sales order
     */
    create: async (data) => {
      return apiClient.post(ENDPOINTS.SALES_ORDER_BOOKING.CREATE, data);
    },

    /**
     * Update existing sales order
     * @param {string} id - Sales order ID
     * @param {Object} data - Updated sales order data
     * @returns {Promise<Object>} Updated sales order
     */
    update: async (id, data) => {
      return apiClient.put(ENDPOINTS.SALES_ORDER_BOOKING.UPDATE(id), data);
    },

    /**
     * Delete sales order
     * @param {string} id - Sales order ID
     * @returns {Promise<Object>} Delete response
     */
    delete: async (id) => {
      return apiClient.delete(ENDPOINTS.SALES_ORDER_BOOKING.DELETE(id));
    },

    /**
     * Get sales orders by order received ID
     * @param {string} orderReceivedId - Order received ID
     * @returns {Promise<Object>} List of sales orders for the order
     */
    getByOrderReceived: async (orderReceivedId) => {
      const queryString = buildQueryParams({ orderReceived: orderReceivedId });
      return apiClient.get(`${ENDPOINTS.SALES_ORDER_BOOKING.LIST}${queryString}`);
    },
  },

  // ==================== ORDER MODE ====================
  orderMode: {
    /**
     * Get all order modes
     * @param {Object} params - Query parameters
     * @returns {Promise<Object>} List of order modes
     */
    getAll: async (params = {}) => {
      const queryString = buildQueryParams(params);
      return apiClient.get(`${ENDPOINTS.ORDER_MODE.LIST}${queryString}`);
    },

    /**
     * Get order mode by ID
     * @param {string} id - Order mode ID
     * @returns {Promise<Object>} Order mode details
     */
    getById: async (id) => {
      return apiClient.get(ENDPOINTS.ORDER_MODE.DETAIL(id));
    },

    /**
     * Create new order mode
     * @param {Object} data - Order mode data
     * @returns {Promise<Object>} Created order mode
     */
    create: async (data) => {
      return apiClient.post(ENDPOINTS.ORDER_MODE.CREATE, data);
    },

    /**
     * Update existing order mode
     * @param {string} id - Order mode ID
     * @param {Object} data - Updated order mode data
     * @returns {Promise<Object>} Updated order mode
     */
    update: async (id, data) => {
      return apiClient.put(ENDPOINTS.ORDER_MODE.UPDATE(id), data);
    },

    /**
     * Delete order mode
     * @param {string} id - Order mode ID
     * @returns {Promise<Object>} Delete response
     */
    delete: async (id) => {
      return apiClient.delete(ENDPOINTS.ORDER_MODE.DELETE(id));
    },
  },
};

// Export individual services for convenience
export const orderReceivedService = orderService.orderReceived;
export const salesOrderBookingService = orderService.salesOrderBooking;
export const orderModeService = orderService.orderMode;

export default orderService;
