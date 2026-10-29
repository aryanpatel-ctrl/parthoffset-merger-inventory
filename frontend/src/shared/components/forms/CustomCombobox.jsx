import React, {
  forwardRef,
  useState,
  useRef,
  useEffect,
  useMemo,
  useImperativeHandle,
} from "react";
import {
  Box,
  InputGroup,
  InputRightElement,
  Text,
  useFormControlContext,
} from "@chakra-ui/react";
import { ChevronDownIcon } from "@chakra-ui/icons";
import CustomInput from "./CustomInput";

/**
 * CustomCombobox
 * An editable text input combobox for ERP forms.
 * Allows users to directly type, edit, backspace, and delete text,
 * while also presenting a clean white ERP-styled dropdown list of
 * suggestions (e.g., fetched cities from pincode lookup).
 */
const CustomCombobox = forwardRef((props, ref) => {
  const {
    value,
    onChange,
    options = [],
    placeholder = "Select or enter...",
    isDisabled = false,
    isReadOnly = false,
    size = "xs",
    style,
    maxH = "180px",
    noOptionsMessage = "No matching options",
    autoComplete = "off",
    ...rest
  } = props;

  const formControl = useFormControlContext();
  const isInvalid = formControl?.isInvalid ?? false;

  // Extract display string from value prop
  const getDisplayString = (val) => {
    if (val === null || val === undefined) return "";
    if (typeof val === "object") return val.name || val.label || val.id || "";
    return String(val);
  };

  const [inputValue, setInputValue] = useState(() => getDisplayString(value));
  const [isOpen, setIsOpen] = useState(false);
  const [isTyping, setIsTyping] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);

  const containerRef = useRef(null);
  const inputRef = useRef(null);

  useImperativeHandle(ref, () => inputRef.current);

  // Sync internal state when external value changes
  useEffect(() => {
    setInputValue(getDisplayString(value));
    setIsTyping(false);
  }, [value]);

  // Normalize options to a standard structure { id, name, ... }
  const normalizedOptions = useMemo(() => {
    if (!Array.isArray(options)) return [];
    return options.map((opt) => {
      if (typeof opt === "string") {
        return { id: opt, name: opt };
      }
      return {
        id: opt.id ?? opt.value ?? opt.name ?? "",
        name: opt.name ?? opt.label ?? opt.id ?? "",
        ...opt,
      };
    });
  }, [options]);

  // Filter options based on typed input only when the user is actively typing
  const filteredOptions = useMemo(() => {
    if (!isTyping) {
      return normalizedOptions;
    }
    const query = (inputValue || "").trim().toLowerCase();
    if (!query) return normalizedOptions;
    return normalizedOptions.filter((opt) =>
      (opt.name || "").toLowerCase().includes(query)
    );
  }, [normalizedOptions, inputValue, isTyping]);

  // Close dropdown on outside click
  useEffect(() => {
    const handleOutsideClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setIsOpen(false);
        setIsTyping(false);
        setHighlightedIndex(-1);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    return () => document.removeEventListener("mousedown", handleOutsideClick);
  }, []);

  // Handle typing / direct editing in the text input
  const handleInputChange = (e) => {
    const newText = e.target.value;
    setInputValue(newText);
    setIsTyping(true);
    setHighlightedIndex(-1);
    if (!isOpen && !isDisabled && !isReadOnly) {
      setIsOpen(true);
    }

    if (!onChange) return;

    if (!newText.trim()) {
      onChange(null);
      return;
    }

    // Check if typed text exactly matches one of the options
    const exactMatch = normalizedOptions.find(
      (opt) => (opt.name || "").toLowerCase() === newText.trim().toLowerCase()
    );
    if (exactMatch) {
      onChange(exactMatch);
    } else {
      // Allow custom typed text
      onChange({ id: newText, name: newText });
    }
  };

  // Handle selecting an option from the dropdown list
  const handleSelectOption = (opt) => {
    const optName = opt.name || opt.id || "";
    setInputValue(optName);
    setIsOpen(false);
    setIsTyping(false);
    setHighlightedIndex(-1);
    if (onChange) {
      onChange(opt);
    }
    inputRef.current?.focus();
  };

  // Handle keyboard navigation
  const handleKeyDown = (e) => {
    if (isDisabled || isReadOnly) return;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setIsTyping(false);
        setHighlightedIndex(0);
      } else {
        setHighlightedIndex((prev) =>
          prev < filteredOptions.length - 1 ? prev + 1 : 0
        );
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!isOpen) {
        setIsOpen(true);
        setIsTyping(false);
        setHighlightedIndex(filteredOptions.length - 1);
      } else {
        setHighlightedIndex((prev) =>
          prev > 0 ? prev - 1 : filteredOptions.length - 1
        );
      }
    } else if (e.key === "Enter") {
      if (isOpen && highlightedIndex >= 0 && filteredOptions[highlightedIndex]) {
        e.preventDefault();
        e.stopPropagation();
        handleSelectOption(filteredOptions[highlightedIndex]);
      }
    } else if (e.key === "Escape") {
      setIsOpen(false);
      setIsTyping(false);
      setHighlightedIndex(-1);
    }
  };

  const toggleDropdown = () => {
    if (isDisabled || isReadOnly) return;
    setIsOpen((prev) => {
      const next = !prev;
      if (next) {
        setIsTyping(false);
      }
      return next;
    });
    if (!isOpen) {
      setIsTyping(false);
      inputRef.current?.focus();
    }
  };

  return (
    <Box ref={containerRef} position="relative" width="100%">
      <InputGroup size={size}>
        <CustomInput
          ref={inputRef}
          value={inputValue}
          placeholder={placeholder}
          isDisabled={isDisabled}
          isReadOnly={isReadOnly}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => {
            if (!isDisabled && !isReadOnly && normalizedOptions.length > 0) {
              setIsOpen(true);
              setIsTyping(false);
            }
          }}
          onClick={() => {
            if (!isDisabled && !isReadOnly && normalizedOptions.length > 0) {
              setIsOpen(true);
              setIsTyping(false);
            }
          }}
          autoComplete={autoComplete}
          style={{
            ...style,
            paddingRight: "26px",
          }}
          {...rest}
        />
        <InputRightElement
          h="100%"
          w="24px"
          cursor={isDisabled || isReadOnly ? "not-allowed" : "pointer"}
          onClick={toggleDropdown}
          zIndex={2}
        >
          <ChevronDownIcon
            boxSize={3.5}
            color={isDisabled || isReadOnly ? "gray.300" : "gray.500"}
            transition="transform 0.2s"
            transform={isOpen ? "rotate(180deg)" : "rotate(0deg)"}
          />
        </InputRightElement>
      </InputGroup>

      {/* ERP Themed Dropdown List */}
      {isOpen && !isDisabled && !isReadOnly && normalizedOptions.length > 0 && (
        <Box
          position="absolute"
          top="calc(100% + 2px)"
          left={0}
          right={0}
          zIndex={1600}
          bg="white"
          color="#1A202C"
          border="1px solid"
          borderColor="#CBD5E0"
          borderRadius="md"
          boxShadow="0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)"
          maxH={maxH}
          overflowY="auto"
          sx={{
            "&::-webkit-scrollbar": { width: "4px" },
            "&::-webkit-scrollbar-track": { background: "transparent" },
            "&::-webkit-scrollbar-thumb": {
              background: "#CBD5E0",
              borderRadius: "10px",
            },
          }}
        >
          {filteredOptions.length === 0 ? (
            <Box px={3} py={2} textAlign="center">
              <Text fontSize="12px" color="gray.500">
                {noOptionsMessage}
              </Text>
            </Box>
          ) : (
            filteredOptions.map((opt, idx) => {
              const isSelected =
                (opt.name || "").toLowerCase() === (inputValue || "").trim().toLowerCase();
              const isHighlighted = idx === highlightedIndex;

              return (
                <Box
                  key={`${opt.id || opt.name}-${idx}`}
                  px={3}
                  py={1.5}
                  fontSize="12px"
                  cursor="pointer"
                  bg={
                    isHighlighted
                      ? "#275B9B"
                      : isSelected
                      ? "#EDF2F7"
                      : "transparent"
                  }
                  color={isHighlighted ? "white" : isSelected ? "#275B9B" : "#1A202C"}
                  fontWeight={isSelected ? "semibold" : "normal"}
                  _hover={{
                    bg: "#275B9B",
                    color: "white",
                  }}
                  onMouseDown={(e) => {
                    // Prevent blur so handleSelectOption fires seamlessly
                    e.preventDefault();
                    handleSelectOption(opt);
                  }}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                >
                  <Text isTruncated width="100%">
                    {opt.name}
                  </Text>
                </Box>
              );
            })
          )}
        </Box>
      )}
    </Box>
  );
});

export default CustomCombobox;
