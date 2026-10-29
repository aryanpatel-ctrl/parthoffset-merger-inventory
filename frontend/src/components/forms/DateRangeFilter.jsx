/**
 * DateRangeFilter - Reusable date range filter for reports
 * Encapsulates from/to date inputs with validation
 *
 * Usage:
 * <DateRangeFilter
 *   fromDate={fromDate}
 *   toDate={toDate}
 *   onFromDateChange={setFromDate}
 *   onToDateChange={setToDate}
 *   errors={errors}
 *   onClearErrors={() => setErrors({})}
 * />
 */

import { HStack } from '@chakra-ui/react';
import DateInputField from './DateInputField';
import { getToday } from '../../utils/dateUtils';

const DateRangeFilter = ({
  fromDate = '',
  toDate = '',
  onFromDateChange,
  onToDateChange,
  errors = {},
  onClearFromError,
  onClearToError,
  maxDate,
  fromLabel = 'From Date',
  toLabel = 'To Date',
  maxW = '160px',
}) => {
  const today = maxDate || getToday();

  return (
    <HStack spacing={4} align="flex-start">
      <DateInputField
        label={fromLabel}
        value={fromDate}
        onChange={onFromDateChange}
        error={errors.fromDate}
        maxDate={today}
        maxW={maxW}
        onClearError={onClearFromError}
      />
      <DateInputField
        label={toLabel}
        value={toDate}
        onChange={onToDateChange}
        error={errors.toDate}
        maxDate={today}
        minDate={fromDate}
        maxW={maxW}
        onClearError={onClearToError}
      />
    </HStack>
  );
};

/**
 * Validate date range for reports
 * @param {string} fromDate - From date in YYYY-MM-DD
 * @param {string} toDate - To date in YYYY-MM-DD
 * @param {string} maxDate - Optional max date (defaults to today)
 * @returns {object} errors object { fromDate, toDate }
 */
export const validateDateRange = (fromDate, toDate, maxDate) => {
  const today = maxDate || getToday();
  const errors = {};

  if (fromDate > today) {
    errors.fromDate = 'Future dates are not allowed.';
  }
  if (toDate > today) {
    errors.toDate = 'Future dates are not allowed.';
  }
  if (fromDate && toDate && fromDate > toDate) {
    errors.toDate = 'To Date cannot be earlier than From Date.';
  }

  return errors;
};

/**
 * Build date filters array for API
 * @param {string} fromDate - From date in YYYY-MM-DD
 * @param {string} toDate - To date in YYYY-MM-DD
 * @param {string} columnName - Column name for filter (default: 'date')
 * @returns {array} filters array for API
 */
export const buildDateFilters = (fromDate, toDate, columnName = 'date') => {
  const filters = [];

  if (fromDate && toDate) {
    filters.push({
      columnName,
      searchType: 'between',
      searchValue: `${fromDate},${toDate}`,
    });
  } else if (fromDate) {
    filters.push({
      columnName,
      searchType: 'gte',
      searchValue: fromDate,
    });
  } else if (toDate) {
    filters.push({
      columnName,
      searchType: 'lte',
      searchValue: toDate,
    });
  }

  return filters;
};

export default DateRangeFilter;
