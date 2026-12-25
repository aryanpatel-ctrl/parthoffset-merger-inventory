import React, { forwardRef, useState, useMemo, useRef, useEffect, useCallback } from "react";
import {
  Menu as ChakraMenu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  Box,
  Text,
  Portal,
  useFormControlContext,
  useMenuState,
  Spinner,
} from "@chakra-ui/react";

import { ChevronDownIcon } from "@chakra-ui/icons";
import { useTheme } from "../../../Admin/context/ThemeContext";
import { focusNeighbour } from "../../../utils/focusMove";
import CustomInput from "./CustomInput";
import DropdownEmpty from "./DropdownEmpty";

// Hands the open menu's close function to the select that owns it (a child of <Menu> is the one place that can read it)
const MenuCloseHandle = ({ closeRef }) => {
  const { onClose } = useMenuState();
  closeRef.current = onClose;
  return null;
};

// Type cast Menu to any to resolve JSX version mismatch between React and Chakra/IDE.
const Menu = ChakraMenu;

// Searchable lists render this many options at first; scrolling to the bottom shows the next batch
const SEARCHABLE_PAGE_SIZE = 100;

// Word-by-word match, like the server's dropdown search: every typed word must appear in the label, in any
// order ("70 maplitho" finds "Maplitho - 70 GSM - 23×36"); 23x36 / 23×36 count as the same size; accents are
// ignored (é = e)
const normalizeText = (text) =>
  String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/×/g, "x");
const labelMatches = (label, term) => {
  const text = normalizeText(Array.isArray(label) ? label.join(" ") : label);
  return normalizeText(term)
    .replace(/(\d)\s*[x*]\s*(\d)/g, "$1x$2")
    .split(/[\s,]+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
};

// Labels are usually strings, sometimes arrays of strings/numbers (e.g. {name} - {code})
const sameLabel = (a, b) =>
  a === b ||
  (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((part, i) => part === b[i]));

const sameOptions = (a, b) =>
  a.length === b.length &&
  a.every((opt, i) => opt.value === b[i].value && opt.isDisabled === b[i].isDisabled && opt.title === b[i].title && sameLabel(opt.label, b[i].label));

const CustomSelect = forwardRef((props, ref) => {
  const {
    children,
    value,
    onChange,
    placeholder,
    isDisabled = false,
    isReadOnly = false,
    isSearchable = false,
    placement = "bottom-start",
    menuMaxH = "200px",
    // Optional "Add New" item; called with the text typed in the search box so the add form can pre-fill it
    onAddNew,
    addNewLabel,
    // Optional server search for long lists: called with the typed text (debounced); the parent adds the
    // results to its options. Used where only part of the list is loaded up front. It may resolve with the
    // matching values (ids): those options are shown for that text even when their label does not contain
    // it (e.g. a supplier found by its code or GST No.).
    onSearch,
    size = "xs",
    style,
    autoComplete,
    // Options still loading: the select shows "Loading…" (and a small spinner) instead of the placeholder, so a
    // form can render before its dropdown lists arrive. Options already there stay listed (a server search /
    // next page loading) — the list only says "Loading..." while it has nothing to show
    isLoading = false,
    noOptionsMessage = "No results found",
    ...rest
  } = props;
  const { getStyles } = useTheme();
  const themeStyles = getStyles("select");

  const formControl = useFormControlContext();
  const isInvalid = formControl?.isInvalid ?? false;

  const { textAlign = "left", width, fontSize, minW, ...otherProps } = rest;

  const [searchTerm, setSearchTerm] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [visibleCount, setVisibleCount] = useState(SEARCHABLE_PAGE_SIZE);

  useEffect(() => {
    if (!isOpen) {
      setSearchTerm("");
      setVisibleCount(SEARCHABLE_PAGE_SIZE);
    }
  }, [isOpen]);

  useEffect(() => {
    setVisibleCount(SEARCHABLE_PAGE_SIZE);
  }, [searchTerm]);

  const handleMenuListScroll = (e) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollTop + clientHeight >= scrollHeight - 30) {
      setVisibleCount((prev) => prev + SEARCHABLE_PAGE_SIZE);
    }
  };

  // Search state – only used when isSearchable=true
  const searchInputRef = useRef(null);

  // The select's own button (also given to the parent's ref) and the open menu's close function: a Tab pressed in the
  // open list closes it and moves focus on from the button (handleMenuListKeyDown)
  const triggerRef = useRef(null);
  const closeMenuRef = useRef(null);
  const setTriggerRef = useCallback((node) => {
    triggerRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);

  // Extract <option> children into a flat array.
  // `children` is a new object on every parent render, so the array is rebuilt each time; when the
  // options are the same as last time we keep the previous array so the filtered / rendered lists
  // below stay memoized instead of being recomputed on every keystroke in the parent form.
  const previousOptionsRef = useRef([]);
  const options = useMemo(() => {
    const extractOptions = (node) =>
      React.Children.toArray(node).flatMap((child) => {
        if (!React.isValidElement(child)) return [];
        if (child.type === React.Fragment) return extractOptions(child.props.children);
        if (child.type === "option" || child.type?.displayName === "option") {
          return [{
            value: child.props.value,
            label: child.props.children || child.props.label || "",
            isDisabled: !!(child.props.disabled || child.props.isDisabled),
            // A disabled option says why on hover (no warning text on screens)
            title: child.props.title || undefined,
            testId: child.props["data-testid"] || undefined
          }];
        }
        return [];
      });
    const next = extractOptions(children);
    const prev = previousOptionsRef.current;
    if (sameOptions(prev, next)) return prev;
    previousOptionsRef.current = next;
    return next;
  }, [children]);

  // Server matches for a search text: { term, ids } (only from onSearch that resolves with ids)
  const [remoteHits, setRemoteHits] = useState(null);

  // Filter only when isSearchable is on and a search term exists
  const displayedOptions = useMemo(() => {
    if (!isSearchable || !searchTerm.trim()) return options;
    const hits = remoteHits && remoteHits.term === searchTerm.trim() ? remoteHits.ids : null;
    return options.filter((opt) =>
      labelMatches(opt.label, searchTerm) || (hits && hits.has(String(opt.value))));
  }, [options, searchTerm, isSearchable, remoteHits]);

  const selectedOption = useMemo(
    () => options.find((opt) => String(opt.value) === String(value)),
    [options, value]
  );
  const hasValue = value !== undefined && value !== null && String(value) !== "";

  const handleValueChange = (newValue) => {
    if (onChange) {
      onChange({ target: { value: newValue, name: otherProps.name || "" } });
    }
    // Close the controlled menu when in searchable mode
    if (isSearchable) {
      setIsOpen(false);
      setSearchTerm("");
    }
  };

  // "Add New": receives the current search text so the add form can pre-fill it
  const handleAddNew = () => {
    const typed = searchTerm.trim();
    setIsOpen(false);
    setSearchTerm("");
    onAddNew(typed);
  };

  // Ask the server for matches while typing (only when the parent passes onSearch)
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const term = searchTerm.trim();
    if (!isSearchable || !onSearch || term.length < 2) return undefined;
    let active = true;
    const t = setTimeout(() => {
      setSearching(true);
      Promise.resolve(onSearch(term))
        .then((ids) => {
          // Only the answer for the text still typed (a late answer for older text is ignored)
          if (active && Array.isArray(ids)) setRemoteHits({ term, ids: new Set(ids.map(String)) });
        })
        .catch(() => {})
        .finally(() => { if (active) setSearching(false); });
    }, 300);
    return () => { active = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchTerm, isSearchable]);

  const handleMenuListKeyDown = (e) => {
    // Tab in the open list (searchable or not): Chakra's menu blocks it, so the list closes and focus moves to the next
    // field (Shift+Tab: the previous one) as Tab would. Focus goes first: Chakra then leaves it where it is
    if (e.key === "Tab") {
      e.preventDefault();
      setSearchTerm("");
      focusNeighbour(triggerRef.current, e.shiftKey);
      closeMenuRef.current?.();
      return;
    }

    if (!isSearchable) return;

    const activeEl = document.activeElement;
    if (!activeEl) return;

    // Get all menu items currently visible in the DOM
    const menuEl = searchInputRef.current?.closest("[role='menu']");
    if (!menuEl) return;

    const items = Array.from(menuEl.querySelectorAll("[role='menuitem']"));

    // Check if focused on the search input
    const isSearchFocused = activeEl === searchInputRef.current;
    const currentIndex = items.indexOf(activeEl);

    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      if (isSearchFocused) {
        if (items.length > 0) {
          items[0].focus();
        }
      } else {
        const nextIndex = currentIndex + 1;
        if (items[nextIndex]) {
          items[nextIndex].focus();
        }
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      if (!isSearchFocused) {
        const prevIndex = currentIndex - 1;
        if (prevIndex < 0) {
          searchInputRef.current?.focus();
          setTimeout(() => {
            searchInputRef.current?.select();
          }, 10);
        } else if (items[prevIndex]) {
          items[prevIndex].focus();
        }
      }
    } else if (e.key === "Enter") {
      if (isSearchFocused) {
        const firstOption = items.find((el) => !el.hasAttribute("data-add-new"));
        if (firstOption) {
          e.preventDefault();
          e.stopPropagation();
          firstOption.click();
        }
      } else if (currentIndex >= 0) {
        e.preventDefault();
        e.stopPropagation();
        activeEl.click();
      }
    } else if (e.key === " ") {
      if (!isSearchFocused && currentIndex >= 0) {
        e.preventDefault();
        e.stopPropagation();
        activeEl.click();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      setSearchTerm("");
      // Put focus back on the MenuButton trigger
      triggerRef.current?.focus();
    }
  };

  // Auto-focus search input when the menu opens in searchable mode
  useEffect(() => {
    if (isSearchable && isOpen) {
      const t = setTimeout(() => searchInputRef.current?.focus(), 50);
      return () => clearTimeout(t);
    }
    if (!isOpen) setSearchTerm("");
  }, [isOpen, isSearchable]);

  // Close dropdown on scrolling any container outside the dropdown menu list
  useEffect(() => {
    if (!isOpen) return;

    const handleScroll = (event) => {
      const menuEl = searchInputRef.current?.closest("[role='menu']");
      if (menuEl && !menuEl.contains(event.target)) {
        setIsOpen(false);
        setSearchTerm("");
      }
    };

    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [isOpen]);

  // Controlled-open props spread only when isSearchable=true
  const controlledMenuProps = isSearchable
    ? { isOpen, onOpen: () => setIsOpen(true), onClose: () => { setIsOpen(false); setSearchTerm(""); } }
    : {};

  // Focused, or open: the border and ring of the focused text boxes, from the same setting (styles/style.js, select.focusBorderColor,
  // what Chakra's focusBorderColor means: that border colour and a 1px ring of it). A field marked invalid stays red
  const focusColor = themeStyles.focusBorderColor;
  const focusStyle = isInvalid ? undefined : { borderColor: focusColor, boxShadow: `0 0 0 1px ${focusColor}`, outline: "none" };

  const selectBg = isReadOnly || isDisabled ? "#E8F0F7" : (otherProps.bg || "white");
  const selectBorderColor = isInvalid ? "#E53E3E" : (isReadOnly || isDisabled ? "#CBD5E1" : (otherProps.borderColor || "#e2e8f0"));

  return (
    <Box position="relative" width={width || "100%"}>
      <Menu isLazy matchWidth placement={placement} strategy="fixed" closeOnScroll={true} gutter={0} {...controlledMenuProps}>
        {({ isOpen: _menuIsOpen }) => (
          <>
            <MenuCloseHandle closeRef={closeMenuRef} />
            <MenuButton
              ref={setTriggerRef}
              as={Button}
              isDisabled={isDisabled || isReadOnly}
              tabIndex={isDisabled || isReadOnly ? -1 : 0}
              width="100%"
              size={size}
              variant="outline"
              rightIcon={
                <Box as="span" ml={textAlign === "center" ? 0 : "auto"} mr={textAlign === "center" ? -2 : 0}>
                  {isLoading && !selectedOption ? (
                    <Spinner size="xs" color="#A0AEC0" thickness="1.5px" />
                  ) : (
                    <ChevronDownIcon color="#4C585B" />
                  )}
                </Box>
              }
              aria-busy={isLoading || undefined}
              textAlign={textAlign}
              fontWeight="normal"
              borderRadius={themeStyles.borderRadius || otherProps.borderRadius || "md"}
              borderColor={selectBorderColor}
              boxShadow={isInvalid ? "0px 0px 0px 1px #E53E3E" : ""}
              bg={selectBg}
              _hover={{ borderColor: isInvalid ? "#E53E3E" : "#cbd5e0", bg: selectBg }}
              _active={{ bg: selectBg }}
              _focusVisible={focusStyle}
              _expanded={focusStyle}
              _disabled={{
                bg: "#E8F0F7",
                borderColor: "#CBD5E1",
                color: "#181C32",
                opacity: 1,
                cursor: "not-allowed",
              }}
              h="24px"
              px={2}
              aria-invalid={isInvalid}
              style={style}
              onKeyDown={(e) => {
                if (rest.onKeyDown) rest.onKeyDown(e);
                // Only in searchable mode: typing opens the menu and seeds the search
                if (isSearchable && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                  setSearchTerm(e.key);
                  setIsOpen(true);
                }
              }}
              sx={{
                "&[aria-invalid='true']": { animation: "shake 0.5s both" },
                "& .chakra-button__icon": {
                  marginLeft: textAlign === "center" ? "0" : "auto",
                  display: textAlign === "center" ? "inline-flex" : "flex",
                  position: textAlign === "center" ? "absolute" : "relative",
                  right: textAlign === "center" ? "8px" : "auto",
                },
              }}
            >
              <Text
                isTruncated
                color={selectedOption ? "black" : "#4C585B"}
                fontSize={fontSize || "12px"}
                fontWeight="normal"
                textAlign={textAlign}
                display="block"
              >
                {selectedOption ? selectedOption.label : isLoading ? "Loading…" : placeholder}
              </Text>
            </MenuButton>

            {!isDisabled && !isReadOnly && (
              <Portal>
                <MenuList
                  onKeyDown={handleMenuListKeyDown}
                  onScroll={handleMenuListScroll}
                  zIndex={2000}
                  minW={minW || "130px"}
                  maxH={menuMaxH}
                  overflowY="auto"
                  p={0}
                  bg="white"
                  color="#1A202C"
                  boxShadow="md"
                  borderColor="#e2e8f0"
                  sx={{
                    "&::-webkit-scrollbar": { width: "4px" },
                    "&::-webkit-scrollbar-track": { background: "transparent" },
                    "&::-webkit-scrollbar-thumb": { background: "#CBD5E0", borderRadius: "10px" },
                  }}
                >
                  {/* Search input — only rendered when isSearchable=true */}
                  {isSearchable && (
                    <Box p={2} position="sticky" top="0" bg="white" zIndex={1} borderBottom="1px" borderColor="gray.100">
                      <CustomInput
                        ref={searchInputRef}
                        size="xs"
                        h="28px"
                        placeholder="Search..."
                        value={searchTerm}
                        autoComplete={autoComplete}
                        onChange={(e) => setSearchTerm(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === " ") e.stopPropagation();
                        }}
                      />
                    </Box>
                  )}

                  {onAddNew && (!isDisabled && !isReadOnly) && (
                    <MenuItem
                      data-add-new=""
                      onClick={(e) => {
                        e.stopPropagation();
                        handleAddNew();
                      }}
                      fontSize="12px"
                      minH="28px"
                      py={1}
                      color="blue.500 !important"
                      fontWeight="bold"
                      bg="white !important"
                      _hover={{ bg: "#275B9B !important", color: "white !important" }}
                      _focus={{ bg: "#275B9B !important", color: "white !important" }}
                      _active={{ bg: "#275B9B !important", color: "white !important" }}
                      _focusVisible={{ bg: "#275B9B !important", color: "white !important", boxShadow: "none !important" }}
                      textAlign={textAlign}
                    >
                      <Text isTruncated width="100%" textAlign={textAlign} color="inherit">
                        ➕ {addNewLabel || "Add New"}
                      </Text>
                    </MenuItem>
                  )}

                  {/* The placeholder row is the way to clear a choice, so it is shown only when there is something to clear and the field
                      may be left empty: not for a required field, and not while nothing is chosen (it would just repeat the box's own
                      placeholder above an empty list). Hidden while searching */}
                  {placeholder && hasValue && !formControl?.isRequired && (!isSearchable || !searchTerm) && (
                    <MenuItem
                      onClick={() => handleValueChange("")}
                      fontSize="12px"
                      minH="28px"
                      py={1}
                      color="#1A202C !important"
                      bg="white"
                      _hover={{ bg: "#275B9B !important", color: "white !important" }}
                      _focus={{ bg: "#275B9B !important", color: "white !important" }}
                      _active={{ bg: "#275B9B !important", color: "white !important" }}
                      _focusVisible={{ bg: "#275B9B !important", color: "white !important", boxShadow: "none !important" }}
                      textAlign={textAlign}
                    >
                      <Text isTruncated width="100%" textAlign={textAlign} color="inherit">{placeholder}</Text>
                    </MenuItem>
                  )}

                  {/* Loading, Empty, and Search states */}
                  {/* Searching (a typed text) is handled below: a server search may still add options */}
                  {isLoading && options.length === 0 && !(isSearchable && searchTerm) ? (
                    <Box p={3} textAlign="center">
                      <Spinner size="xs" color="blue.500" mr={2} />
                      <Text as="span" fontSize="12px" color="gray.500">Loading...</Text>
                    </Box>
                  ) : options.length === 0 && !(isSearchable && searchTerm) ? (
                    <DropdownEmpty>{noOptionsMessage}</DropdownEmpty>
                  ) : isSearchable && searchTerm && displayedOptions.length === 0 ? (
                    <DropdownEmpty>
                      {searching || isLoading ? "Searching…" : options.length === 0 ? noOptionsMessage : "No results found"}
                    </DropdownEmpty>
                  ) : (
                    displayedOptions.slice(0, isSearchable ? visibleCount : displayedOptions.length).map((opt, index) => (
                      <MenuItem
                        key={`${opt.value}-${index}`}
                        isDisabled={opt.isDisabled}
                        title={opt.title}
                        data-testid={opt.testId}
                        onClick={() => {
                          if (!opt.isDisabled) handleValueChange(opt.value);
                        }}
                        fontSize="12px"
                        minH="28px"
                        py={1}
                        color={opt.isDisabled ? "#A0AEC0 !important" : (String(opt.value) === String(value) ? "white !important" : "#1A202C !important")}
                        bg={opt.isDisabled ? "#F7FAFC !important" : (String(opt.value) === String(value) ? "#275B9B !important" : "white !important")}
                        cursor={opt.isDisabled ? "not-allowed !important" : "pointer"}
                        _hover={opt.isDisabled ? { bg: "#F7FAFC !important", color: "#A0AEC0 !important" } : { bg: "#275B9B !important", color: "white !important" }}
                        _focus={opt.isDisabled ? { bg: "#F7FAFC !important", color: "#A0AEC0 !important" } : { bg: "#275B9B !important", color: "white !important" }}
                        _active={opt.isDisabled ? { bg: "#F7FAFC !important", color: "#A0AEC0 !important" } : { bg: "#275B9B !important", color: "white !important" }}
                        _focusVisible={{ bg: opt.isDisabled ? "#F7FAFC !important" : "#275B9B !important", color: opt.isDisabled ? "#A0AEC0 !important" : "white !important", boxShadow: "none !important" }}
                        textAlign={textAlign}
                      >
                        <Text isTruncated width="100%" textAlign={textAlign} color="inherit">{opt.label}</Text>
                      </MenuItem>
                    ))
                  )}

                  {isSearchable && displayedOptions.length > visibleCount && (
                    <Box p={1.5} bg="gray.50" borderTop="1px" borderColor="gray.100" textAlign="center">
                      <Text fontSize="11px" color="gray.500" fontStyle="italic">
                        Scroll down for more ({visibleCount} of {displayedOptions.length})
                      </Text>
                    </Box>
                  )}
                </MenuList>
              </Portal>
            )}
          </>
        )}
      </Menu>
    </Box>
  );
});

export default CustomSelect;
