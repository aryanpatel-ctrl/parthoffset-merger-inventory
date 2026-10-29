/**
 * DateInputField - Reusable date input with mask and picker
 * Handles DD/MM/YYYY display format with YYYY-MM-DD state format
 *
 * Usage:
 * <DateInputField
 *   label="From Date"
 *   value={fromDate}       // YYYY-MM-DD format
 *   onChange={setFromDate} // receives YYYY-MM-DD format
 *   error={errors.fromDate}
 *   maxDate={today}        // optional
 * />
 */

import { useRef } from 'react';

import { FormControl, FormErrorMessage, InputGroup, InputRightElement } from '@chakra-ui/react';
import { CalendarIcon } from '@chakra-ui/icons';
import InputMask from 'react-input-mask';
import CustomFormLabel from '@shared/components/forms/CustomFormLabel';
import CustomInput from '@shared/components/forms/CustomInput';
import { toDisplayDate, toStateDate } from '@utils/dateUtils';

const DateInputField = ({
  label,
  value = '',
  onChange,
  error = '',
  maxDate,
  minDate,
  placeholder = 'DD/MM/YYYY',
  size = 'sm',
  maxW = '160px',
  isRequired = false,
  isDisabled = false,
  onClearError,
}) => {
  const datePickerRef = useRef(null);

  const handleMaskChange = (e) => {
    const stateVal = toStateDate(e.target.value);
    onChange(stateVal);
    if (onClearError) onClearError();
  };

  const handlePickerChange = (e) => {
    onChange(e.target.value);
    if (onClearError) onClearError();
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      datePickerRef.current?.showPicker();
    }
  };

  return (
    <FormControl maxW={maxW} isInvalid={!!error} isRequired={isRequired} isDisabled={isDisabled}>
      {label && <CustomFormLabel>{label}</CustomFormLabel>}
      <InputGroup size={size}>
        <InputMask
          mask="99/99/9999"
          value={toDisplayDate(value)}
          onChange={handleMaskChange}
          disabled={isDisabled}
        >
          {(inputProps) => (
            <CustomInput
              {...inputProps}
              placeholder={placeholder}
              style={{ height: '1.5rem', fontSize: '0.75rem' }}
              onKeyDown={handleKeyDown}
            />
          )}
        </InputMask>
        <InputRightElement
          h="1.5rem"
          pr={1}
          cursor={isDisabled ? 'not-allowed' : 'pointer'}
          onClick={() => !isDisabled && datePickerRef.current?.showPicker()}
        >
          <CalendarIcon color="gray.500" fontSize="0.75rem" />
          <input
            type="date"
            ref={datePickerRef}
            tabIndex={-1}
            value={value}
            max={maxDate}
            min={minDate}
            onChange={handlePickerChange}
            disabled={isDisabled}
            style={{
              position: 'absolute',
              width: '100%',
              height: '100%',
              opacity: 0,
              cursor: isDisabled ? 'not-allowed' : 'pointer',
            }}
          />
        </InputRightElement>
      </InputGroup>
      {error && <FormErrorMessage fontSize="xs">{error}</FormErrorMessage>}
    </FormControl>
  );
};

export default DateInputField;
