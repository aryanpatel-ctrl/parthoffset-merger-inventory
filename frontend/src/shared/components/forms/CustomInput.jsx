import React, { useState, forwardRef, useRef, useLayoutEffect } from "react";
import { Input, Text } from "@chakra-ui/react";
import { useTheme } from "../../../Admin/context/ThemeContext";
import { useApiCall } from "../../../Admin/context/ApiCallContext";
import urlCreator from "../../../styles/urlCreator";
import { formatName } from "../../../utils/dataUtils";

// C0 / DEL / C1 control characters (NUL, escape, bell ...). Tab and line breaks stay: CustomInput is also
// rendered as a textarea (as="textarea"), where they are part of the text
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

const CustomInput = forwardRef(
  (
    {
      designType = 1,
      collection,
      validationField,
      validationValue,
      objectId,
      duplicateMessage,
      // Not passed on to the input element
      regex: _regex, // eslint-disable-line no-unused-vars
      isAddress = false,
      isName,
      isEmojiBlocked = true,
      capitalizeFirst = true,
      children: _children, // eslint-disable-line no-unused-vars
      ...rest
    },
    ref
  ) => {
    const { callApi } = useApiCall();
    const { getStyles } = useTheme();
    const styles = {
      ...getStyles(`input${designType}`),
      _disabled: {
        opacity: 1,
        color: "black",
        cursor: "not-allowed",
        bg: "gray.50",
      },
      _readOnly: {
        opacity: 1,
        color: "black",
        bg: "gray.50",
      },
    };

    const [isFocused, setIsFocused] = useState(false);
    const [error, setError] = useState("");

    const localRef = useRef(null);
    const caretRef = useRef(null);

    React.useImperativeHandle(ref, () => localRef.current);

    useLayoutEffect(() => {
      const input = localRef.current;
      if (!input || !caretRef.current) return;

      const { selectionStart, valueBefore } = caretRef.current;
      caretRef.current = null; // reset instantly

      const supportsSelection = !["number", "date", "datetime-local", "email", "tel", "url"].includes(input.type || "");
      if (!supportsSelection) return;

      if (input.value === valueBefore) {
        try {
          const prevCursor = Math.max(0, selectionStart - 1);
          input.setSelectionRange(prevCursor, prevCursor);
        } catch (err) {}
      } else {
        try {
          input.setSelectionRange(selectionStart, selectionStart);
        } catch (err) {}
      }
    });

    const isExplicitName = isName === true;
    const isExplicitNonName = isName === false;
    const skipAutoCapTypes = ["number", "date", "datetime-local", "email", "password", "tel", "url"];
    const isSupportedInputType = !skipAutoCapTypes.includes(rest.type || "");

    const isNameIdentifier = (str) => {
      if (!str || typeof str !== "string") return false;
      const s = str.trim();
      if (/^(file|sheet|collection|tag|icon|color|image|folder)Name$/i.test(s)) return false;
      if (/name$/i.test(s)) return true;
      if (/\bname\b/i.test(s)) return true;
      return false;
    };

    const isAutoDetectedName = !isAddress && isSupportedInputType && (
      isNameIdentifier(validationField) ||
      isNameIdentifier(rest.name) ||
      isNameIdentifier(rest.placeholder)
    );

    const effectiveIsName = isSupportedInputType && (isExplicitName || (!isExplicitNonName && isAutoDetectedName));

    return (
      <>
        <Input
          ref={localRef}
          {...styles}
          {...rest}
          autoComplete={rest.autoComplete ?? "one-time-code"}
          type={rest.type === "date" && !rest.value && !isFocused ? "text" : rest.type}
          value={rest.value ?? ""}
          onWheel={(e) => {
            if (rest.type === "number") {
              e.target.blur();
            }
            if (rest.onWheel) {
              rest.onWheel(e);
            }
          }}
          placeholder={
            rest.type === "date"
              ? "DD/MM/YYYY"
              : rest.placeholder
          }
          onFocus={(e) => {
            setIsFocused(true);
            if (rest.onFocus) rest.onFocus(e);
          }}
          onChange={(e) => {
            const inputType = rest.type;
            const inputElement = e.target;

            // Capture selection range before any modifications
            let selectionStart = 0;
            let selectionEnd = 0;
            const supportsSelection = !["number", "date", "datetime-local", "email", "tel", "url"].includes(inputType || "");

            if (supportsSelection) {
              selectionStart = inputElement.selectionStart || 0;
              selectionEnd = inputElement.selectionEnd || 0;
            }

            const valueBefore = rest.value ?? "";
            let filteredValue = e.target.value;

            // 1. Only invisible control characters are dropped (a pasted NUL / escape). Text of any
            // language and signs like × ½ Ø ° ₹ are kept as typed: "Board 23×36" must stay "Board 23×36"
            if (isEmojiBlocked) {
              filteredValue = filteredValue.replace(CONTROL_CHARS, "");
            }

            // 2. Auto-capitalize first letter / Format Name (for text-type inputs only); codes typed exactly
            // (lot / batch numbers) pass capitalizeFirst={false} or autoCapitalize="off"
            const capitalize = capitalizeFirst && !["off", "none"].includes(rest.autoCapitalize);
            if (isSupportedInputType && filteredValue.length > 0) {
              if (effectiveIsName && (capitalize || isExplicitName)) {
                filteredValue = formatName(filteredValue);
              } else if (capitalize) {
                filteredValue = filteredValue.charAt(0).toUpperCase() + filteredValue.slice(1);
              }
            }

            // 3. Numeric Field Restrictions (Allow only numbers and dot)
            if (inputType === "number") {
              filteredValue = filteredValue.replace(/[^0-9.]/g, "");
              // Ensure only one dot
              const dots = filteredValue.match(/\./g);
              if (dots && dots.length > 1) {
                const firstDotIndex = filteredValue.indexOf(".");
                filteredValue = filteredValue.substring(0, firstDotIndex + 1) +
                  filteredValue.substring(firstDotIndex + 1).replace(/\./g, "");
              }
            }

            // 3. Address Field Restrictions
            if (isAddress) {
              if (filteredValue.length > 500) {
                filteredValue = filteredValue.substring(0, 500);
              }
            }

            // 4. Generic MaxLength Restriction
            if (rest.maxLength !== undefined && rest.maxLength >= 0) {
              if (filteredValue.length > rest.maxLength) {
                filteredValue = filteredValue.substring(0, rest.maxLength);
              }
            }

            // CRITICAL: Avoid direct e.target.value mutation for types that don't support selection ranges
            if (supportsSelection) {
              const diff = filteredValue.length - e.target.value.length;
              const newStart = Math.max(0, selectionStart + diff);
              const newEnd = Math.max(0, selectionEnd + diff);

              e.target.value = filteredValue;
              inputElement.setSelectionRange(newStart, newEnd);
            }

            if (rest.onChange) {
              rest.onChange(e);
            }

            if (supportsSelection) {
              caretRef.current = {
                selectionStart: inputElement.selectionStart,
                valueBefore,
              };
            }
          }}
          onKeyDown={(e) => {
            if (rest.type === "number") {
              if (["e", "E", "-", "+"].includes(e.key)) {
                e.preventDefault();
              }
            }
            if (rest.onKeyDown) {
              rest.onKeyDown(e);
            }
          }}
          onBlur={async (e) => {
            setIsFocused(false);
            if (rest.onBlur) {
              rest.onBlur(e);
            }
            const trimmedValue = validationValue?.trim();
            if (collection && validationField && trimmedValue) {
              const response = await callApi({
                url: `${urlCreator(["custom-api", "existingField"])}`,
                method: "POST",
                body: JSON.stringify({
                  collection,
                  field: validationField,
                  value: trimmedValue,
                  objectId: objectId,
                }),
                showSuccessToast: false,
                showErrorToast: false,
                needsLoader: false,
              });

              // The server answers 200 with status:false when the value is taken (older servers: an error status)
              const taken = !response.status || response.data?.status === false;
              if (taken) {
                setError(duplicateMessage || response.data?.message || response.message || "value already exists");
              } else setError("");
            }
          }}
        />
        <Text {...getStyles(["form", "errorText"])}>{error}</Text>
      </>
    );
  }
);

export default CustomInput;
