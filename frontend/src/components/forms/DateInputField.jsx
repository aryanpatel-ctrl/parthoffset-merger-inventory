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

import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { FormControl, FormErrorMessage, InputGroup, InputRightElement } from '@chakra-ui/react';
import { CalendarIcon } from '@chakra-ui/icons';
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
  // The text as typed, kept here: the parent holds only a complete date (YYYY-MM-DD), so a half-typed "06/1_/____"
  // would be wiped by any re-render of the page while typing (master data arriving, a list refreshing). Taken from
  // the value only when that changes from outside (the picker, a reset, the record loaded)
  const [text, setText] = useState(() => toDisplayDate(value));
  const [rangeError, setRangeError] = useState('');
  const caretAtEnd = useRef(null);
  useLayoutEffect(() => {
    const input = caretAtEnd.current;
    if (!input) return;
    caretAtEnd.current = null;
    const end = String(input.value || '').length;
    input.setSelectionRange(end, end);
  }, [text]);
  useEffect(() => {
    // A date refused for its range keeps what was typed on screen, with its message
    if (rangeError && !value) return;
    if ((toStateDate(text) || '') !== (value || '')) setText(toDisplayDate(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // Typed digits shown as DD/MM/YYYY (slashes typed or not): no input-mask library, whose caret juggling dropped
  // keystrokes typed fast while the page re-rendered ("06/11/2026" became "06/10/26")
  // A typed date outside what the field allows (or a year far off) is said here and not taken (2026-11-26: a deadline
  // typed over another became 29/12/2601 and was saved)
  const outOfRange = (iso) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return 'Not a date: DD/MM/YYYY';
    const [y, m, d] = iso.split('-').map(Number);
    const real = new Date(Date.UTC(y, m - 1, d));
    if (real.getUTCMonth() !== m - 1 || real.getUTCDate() !== d) return 'Not a date: check the day and month';
    if (minDate && iso < minDate) return `Not before ${toDisplayDate(minDate)}`;
    if (maxDate && iso > maxDate) return `Not after ${toDisplayDate(maxDate)}`;
    const thisYear = new Date().getFullYear();
    if (y < thisYear - 50 || y > thisYear + 10) return `Check the year (${y})`;
    return '';
  };
  const handleMaskChange = (e) => {
    const digits = String(e.target.value || '').replace(/\D/g, '').slice(0, 8);
    // Typed at the end, the caret stays at the end after the slashes are put in (2026-11-26: it was left one place
    // back, so "01/12/2026" typed key by key became 01/22/2601)
    caretAtEnd.current = e.target.selectionStart === String(e.target.value || '').length ? e.target : null;
    const shown = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4, 8)].filter(Boolean).join('/');
    setText(shown);
    if (digits.length === 8) {
      const iso = toStateDate(shown);
      const why = outOfRange(iso);
      setRangeError(why);
      onChange(why ? '' : iso);
    } else {
      setRangeError('');
      onChange(shown);
    }
    if (onClearError) onClearError();
  };

  const handlePickerChange = (e) => {
    setRangeError('');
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
    <FormControl maxW={maxW} isInvalid={!!error || !!rangeError} isRequired={isRequired} isDisabled={isDisabled}>
      {label && <CustomFormLabel>{label}</CustomFormLabel>}
      <InputGroup size={size}>
        <CustomInput
          value={text}
          onChange={handleMaskChange}
          isDisabled={isDisabled}
          inputMode="numeric"
          maxLength={10}
          placeholder={placeholder}
          style={{ height: '1.5rem', fontSize: '0.75rem' }}
          onKeyDown={handleKeyDown}
        />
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
            value={/^\d{4}-\d{2}-\d{2}$/.test(value || '') ? value : ''}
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
      {(rangeError || error) && <FormErrorMessage fontSize="xs">{rangeError || error}</FormErrorMessage>}
    </FormControl>
  );
};

export default DateInputField;
