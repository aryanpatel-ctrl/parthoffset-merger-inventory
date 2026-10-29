/**
 * useArrayField Hook
 * Centralized array field management for forms with line items
 *
 * This hook provides:
 * - Add/remove/update items in an array field
 * - Min/max item constraints
 * - Move items (reorder)
 * - Helper functions for UI state
 *
 * Usage:
 * const { updateItem, addItem, removeItem, getHelpers } = useArrayField({
 *   setFormData,
 *   fieldName: "items",
 *   emptyItem: { name: "", quantity: 0 },
 *   minItems: 1,
 *   maxItems: 50,
 * });
 *
 * const { canAdd, canRemove, count } = getHelpers(formData);
 */

import { useCallback } from "react";

/**
 * Hook for managing array fields in forms
 * @param {Object} options - Configuration options
 * @param {Function} options.setFormData - Form data setter function
 * @param {String} options.fieldName - Name of array field (default: "items")
 * @param {Object} options.emptyItem - Template for new items (default: {})
 * @param {Number} options.minItems - Minimum items allowed (default: 1)
 * @param {Number} options.maxItems - Maximum items allowed (default: Infinity)
 * @returns {Object} Array field management functions
 */
export const useArrayField = (options) => {
  const {
    setFormData,
    fieldName = "items",
    emptyItem = {},
    minItems = 1,
    maxItems = Infinity,
  } = options;

  /**
   * Update a specific field in an item at given index
   * @param {Number} index - Item index
   * @param {String} field - Field name to update
   * @param {*} value - New value
   */
  const updateItem = useCallback((index, field, value) => {
    setFormData(prev => ({
      ...prev,
      [fieldName]: (prev[fieldName] || []).map((item, i) =>
        i === index ? { ...item, [field]: value } : item
      ),
    }));
  }, [setFormData, fieldName]);

  /**
   * Update multiple fields in an item at once
   * @param {Number} index - Item index
   * @param {Object} updates - Object with field:value pairs to update
   */
  const updateItemFields = useCallback((index, updates) => {
    setFormData(prev => ({
      ...prev,
      [fieldName]: (prev[fieldName] || []).map((item, i) =>
        i === index ? { ...item, ...updates } : item
      ),
    }));
  }, [setFormData, fieldName]);

  /**
   * Replace entire item at index
   * @param {Number} index - Item index
   * @param {Object} newItem - Complete replacement item
   */
  const replaceItem = useCallback((index, newItem) => {
    setFormData(prev => ({
      ...prev,
      [fieldName]: (prev[fieldName] || []).map((item, i) =>
        i === index ? newItem : item
      ),
    }));
  }, [setFormData, fieldName]);

  /**
   * Add new item to array
   * @param {Object} item - Item to add (defaults to emptyItem)
   * @returns {Boolean} Whether item was added (false if at maxItems)
   */
  const addItem = useCallback((item = null) => {
    let added = false;
    setFormData(prev => {
      const currentItems = prev[fieldName] || [];
      if (currentItems.length >= maxItems) return prev;
      added = true;
      return {
        ...prev,
        [fieldName]: [...currentItems, { ...(item || emptyItem) }],
      };
    });
    return added;
  }, [setFormData, fieldName, emptyItem, maxItems]);

  /**
   * Add multiple items at once
   * @param {Array} items - Array of items to add
   */
  const addItems = useCallback((items) => {
    if (!Array.isArray(items) || items.length === 0) return;
    setFormData(prev => {
      const currentItems = prev[fieldName] || [];
      const spaceAvailable = maxItems - currentItems.length;
      const itemsToAdd = items.slice(0, spaceAvailable);
      return {
        ...prev,
        [fieldName]: [...currentItems, ...itemsToAdd],
      };
    });
  }, [setFormData, fieldName, maxItems]);

  /**
   * Remove item at index
   * @param {Number} index - Item index to remove
   * @returns {Boolean} Whether item was removed (false if at minItems)
   */
  const removeItem = useCallback((index) => {
    let removed = false;
    setFormData(prev => {
      const currentItems = prev[fieldName] || [];
      if (currentItems.length <= minItems) return prev;
      removed = true;
      return {
        ...prev,
        [fieldName]: currentItems.filter((_, i) => i !== index),
      };
    });
    return removed;
  }, [setFormData, fieldName, minItems]);

  /**
   * Remove multiple items by indices
   * @param {Array} indices - Array of indices to remove
   */
  const removeItems = useCallback((indices) => {
    if (!Array.isArray(indices) || indices.length === 0) return;
    setFormData(prev => {
      const currentItems = prev[fieldName] || [];
      const filteredItems = currentItems.filter((_, i) => !indices.includes(i));
      // Ensure we don't go below minItems
      if (filteredItems.length < minItems) {
        return {
          ...prev,
          [fieldName]: currentItems.slice(0, minItems),
        };
      }
      return {
        ...prev,
        [fieldName]: filteredItems,
      };
    });
  }, [setFormData, fieldName, minItems]);

  /**
   * Move item from one index to another
   * @param {Number} fromIndex - Source index
   * @param {Number} toIndex - Destination index
   */
  const moveItem = useCallback((fromIndex, toIndex) => {
    setFormData(prev => {
      const items = [...(prev[fieldName] || [])];
      if (fromIndex < 0 || fromIndex >= items.length) return prev;
      if (toIndex < 0 || toIndex >= items.length) return prev;
      const [removed] = items.splice(fromIndex, 1);
      items.splice(toIndex, 0, removed);
      return { ...prev, [fieldName]: items };
    });
  }, [setFormData, fieldName]);

  /**
   * Swap two items
   * @param {Number} index1 - First item index
   * @param {Number} index2 - Second item index
   */
  const swapItems = useCallback((index1, index2) => {
    setFormData(prev => {
      const items = [...(prev[fieldName] || [])];
      if (index1 < 0 || index1 >= items.length) return prev;
      if (index2 < 0 || index2 >= items.length) return prev;
      [items[index1], items[index2]] = [items[index2], items[index1]];
      return { ...prev, [fieldName]: items };
    });
  }, [setFormData, fieldName]);

  /**
   * Clear all items and reset to minimum with empty items
   */
  const clearItems = useCallback(() => {
    const initialItems = Array(minItems).fill(null).map(() => ({ ...emptyItem }));
    setFormData(prev => ({
      ...prev,
      [fieldName]: initialItems,
    }));
  }, [setFormData, fieldName, emptyItem, minItems]);

  /**
   * Set all items at once (replace entire array)
   * @param {Array} items - New items array
   */
  const setItems = useCallback((items) => {
    if (!Array.isArray(items)) return;
    setFormData(prev => ({
      ...prev,
      [fieldName]: items,
    }));
  }, [setFormData, fieldName]);

  /**
   * Insert item at specific index
   * @param {Number} index - Index to insert at
   * @param {Object} item - Item to insert
   */
  const insertItem = useCallback((index, item = null) => {
    setFormData(prev => {
      const currentItems = prev[fieldName] || [];
      if (currentItems.length >= maxItems) return prev;
      const newItems = [...currentItems];
      newItems.splice(index, 0, { ...(item || emptyItem) });
      return {
        ...prev,
        [fieldName]: newItems,
      };
    });
  }, [setFormData, fieldName, emptyItem, maxItems]);

  /**
   * Duplicate item at index
   * @param {Number} index - Index of item to duplicate
   */
  const duplicateItem = useCallback((index) => {
    setFormData(prev => {
      const currentItems = prev[fieldName] || [];
      if (currentItems.length >= maxItems) return prev;
      if (index < 0 || index >= currentItems.length) return prev;
      const newItems = [...currentItems];
      newItems.splice(index + 1, 0, { ...currentItems[index] });
      return {
        ...prev,
        [fieldName]: newItems,
      };
    });
  }, [setFormData, fieldName, maxItems]);

  /**
   * Get computed helper values for UI state
   * @param {Object} formData - Current form data
   * @returns {Object} Helper values
   */
  const getHelpers = useCallback((formData) => {
    const items = formData?.[fieldName] || [];
    const count = items.length;
    return {
      items,
      count,
      canAdd: count < maxItems,
      canRemove: count > minItems,
      isEmpty: count === 0,
      isAtMin: count <= minItems,
      isAtMax: count >= maxItems,
      first: items[0] || null,
      last: items[items.length - 1] || null,
    };
  }, [fieldName, maxItems, minItems]);

  /**
   * Calculate totals for numeric fields across all items
   * @param {Object} formData - Current form data
   * @param {String} field - Field name to sum
   * @returns {Number} Sum of field values
   */
  const sumField = useCallback((formData, field) => {
    const items = formData?.[fieldName] || [];
    return items.reduce((sum, item) => {
      const value = parseFloat(item[field]) || 0;
      return sum + value;
    }, 0);
  }, [fieldName]);

  /**
   * Find item by field value
   * @param {Object} formData - Current form data
   * @param {String} field - Field to search
   * @param {*} value - Value to find
   * @returns {Object|null} Found item or null
   */
  const findItem = useCallback((formData, field, value) => {
    const items = formData?.[fieldName] || [];
    return items.find(item => item[field] === value) || null;
  }, [fieldName]);

  /**
   * Find item index by field value
   * @param {Object} formData - Current form data
   * @param {String} field - Field to search
   * @param {*} value - Value to find
   * @returns {Number} Index or -1 if not found
   */
  const findItemIndex = useCallback((formData, field, value) => {
    const items = formData?.[fieldName] || [];
    return items.findIndex(item => item[field] === value);
  }, [fieldName]);

  return {
    // Core operations
    updateItem,
    updateItemFields,
    replaceItem,
    addItem,
    addItems,
    removeItem,
    removeItems,

    // Reordering
    moveItem,
    swapItems,

    // Bulk operations
    clearItems,
    setItems,
    insertItem,
    duplicateItem,

    // Helpers
    getHelpers,
    sumField,
    findItem,
    findItemIndex,
  };
};

export default useArrayField;
