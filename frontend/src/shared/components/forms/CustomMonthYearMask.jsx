import React from "react";
import InputMask from "react-input-mask";
import { Input, FormControl, FormErrorMessage } from "@chakra-ui/react";

/**
 * CustomMonthYearMask - A masked input for MM/YYYY date format
 *
 * @param {string} value - Current value in MM/YYYY format
 * @param {function} onChange - Callback with the new value
 * @param {array} existingMonths - Array of existing month/year values to check for duplicates
 * @param {string} type - "mfg" for manufacturing date, "exp" for expiry date
 * @param {string} compareDate - Date to compare against (for validation)
 * @param {string} error - External error message
 * @param {boolean} isDisabled - Whether the input is disabled
 * @param {boolean} isReadOnly - Whether the input is read-only
 * @param {string} width - Width of the input
 * @param {object} style - Additional inline styles
 * @param {boolean} hideErrorText - Whether to hide the error text below input
 */
export default function CustomMonthYearMask({
  value,
  onChange,
  existingMonths = [],
  type = "mfg",
  compareDate = "",
  error: externalError = "",
  isDisabled = false,
  isReadOnly = false,
  width = "110px",
  style = {},
  hideErrorText = false,
}) {
  const [internalError, setInternalError] = React.useState("");

  const handleChange = (e) => {
    const newValue = e.target.value;
    setInternalError("");

    // Validate on complete input
    const cleaned = (newValue || "").replace(/ /g, "").trim();
    if (cleaned.length === 7 && !cleaned.includes("_")) {
      // Check format
      if (!/^\d{2}\/\d{4}$/.test(cleaned)) {
        setInternalError("Invalid format");
      } else {
        const [month, year] = cleaned.split("/").map(Number);

        // Validate month
        if (month < 1 || month > 12) {
          setInternalError("Invalid month");
        } else {
          // Check for duplicates
          if (existingMonths.includes(cleaned)) {
            setInternalError("Already exists");
          }

          // Type-specific validation
          if (type === "mfg") {
            const date = new Date(year, month - 1, 1);
            const oneYearAgo = new Date();
            oneYearAgo.setFullYear(oneYearAgo.getFullYear() - 1);
            oneYearAgo.setDate(1);
            oneYearAgo.setHours(0, 0, 0, 0);

            if (date < oneYearAgo) {
              setInternalError("Must be within 1 year");
            }
          } else if (type === "exp" && compareDate) {
            const compareCleaned = (compareDate || "").replace(/ /g, "").trim();
            if (/^\d{2}\/\d{4}$/.test(compareCleaned)) {
              const [cMonth, cYear] = compareCleaned.split("/").map(Number);
              const currentDate = new Date(year, month - 1, 1);
              const mfgDate = new Date(cYear, cMonth - 1, 1);

              if (currentDate <= mfgDate) {
                setInternalError("Must be after MFG date");
              }
            }
          }
        }
      }
    }

    onChange(newValue);
  };

  const displayError = externalError || internalError;
  const hasError = !!displayError;

  return (
    <FormControl isInvalid={hasError} width={width}>
      <InputMask
        mask="99/9999"
        value={value || ""}
        onChange={handleChange}
        disabled={isDisabled}
        readOnly={isReadOnly}
      >
        {(inputProps) => (
          <Input
            {...inputProps}
            placeholder="MM/YYYY"
            size="xs"
            borderColor={hasError ? "red.400" : "blue.400"}
            focusBorderColor={hasError ? "red.600" : "blue.600"}
            borderRadius="md"
            style={{
              height: "1.5rem",
              fontSize: "0.75rem",
              textAlign: "center",
              ...style,
            }}
          />
        )}
      </InputMask>
      {!hideErrorText && displayError && (
        <FormErrorMessage fontSize="11px">{displayError}</FormErrorMessage>
      )}
    </FormControl>
  );
}
