import React, { useState, useRef, useEffect, useMemo } from "react";
import {
  Box,
  Checkbox,
  Input,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Button,
  VStack,
  useFormControlContext,
  Text,
  Portal,
  Spinner,
} from "@chakra-ui/react";
import { ChevronDownIcon, ChevronRightIcon } from "@chakra-ui/icons";
import { useTheme } from "../../../Admin/context/ThemeContext";
import CustomInput from "./CustomInput";
import DropdownEmpty from "./DropdownEmpty";
import { focusNeighbour } from "../../../utils/focusMove";

const PortalWrapper = ({ children, usePortal }) => {
  return usePortal ? <Portal>{children}</Portal> : <>{children}</>;
};

const CustomMultiSelect = React.forwardRef(({
  options,
  value: rawValue,
  onChange,
  placeholder = "Select options",
  isdisabled = false,
  isReadOnly = false,
  isNoCondition = false,
  excludeFromSelectAll = [],
  onAddNew,
  addNewLabel = "Add New",
  initialLabels = [],
  chipsOutside = false,
  w = "100%",
  maxW = "100%",
  minW,
  minH = "1.5rem",
  buttonProps = {},
  menuListProps = {},
  closeOnSelect = false,
  forceClose = false,
  optionFooter = null,
  placement = "bottom-start",
  usePortal = true,
  otherValue = "",
  onOtherValueChange,
  otherPlaceholder = "",
  // The option(s) that take a typed note (default: the one called "Other"); a reasons master's "needs a note" flag
  isOtherOption = (val) => String(val || "").toLowerCase() === "other",
  customDisplayLabel,
  isLoading = false,
  noOptionsMessage = "No results found",
  hideSelectAll = false,
  // Server search as typed (a long master: useRemoteSearch's search): resolves with the matching ids; the parent adds
  // the rows found to `options`, and a row matched on a field not in its label still shows (as CustomSelect)
  onSearch,
}, ref) => {
  const value = React.useMemo(() => {
    if (!Array.isArray(rawValue)) return [];
    return rawValue.map((v) => (typeof v === "object" && v !== null ? (v._id || v.value || v.id) : v)).filter(Boolean);
  }, [rawValue]);

  const { getStyles } = useTheme();
  const [search, setSearch] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [expandedValues, setExpandedValues] = useState(() => new Set());
  const containerRef = useRef(null);
  const searchInputRef = useRef(null);
  const itemRefs = useRef([]);
  const selectAllRef = useRef(null);
  const addNewRef = useRef(null);
  const menuListRef = useRef(null);
  const isClickingTrigger = useRef(false);

  const toggleExpand = (optVal, e) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    const valStr = String(optVal);
    setExpandedValues((prev) => {
      const next = new Set(prev);
      if (next.has(valStr)) {
        next.delete(valStr);
      } else {
        next.add(valStr);
      }
      return next;
    });
  };

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => {
        try { searchInputRef.current?.focus({ preventScroll: true }); } catch (_) {}
      }, 0);
    } else {
      setSearch("");
    }
  }, [isOpen]);

  useEffect(() => {
    if (forceClose && isOpen) {
      setIsOpen(false);
      setSearch("");
    }
  }, [forceClose]);

  // Close dropdown when clicking anywhere outside container or menu list
  useEffect(() => {
    if (!isOpen) return;

    const handleOutsideClick = (event) => {
      const isInsideContainer = containerRef.current && containerRef.current.contains(event.target);
      const isInsideMenuList = menuListRef.current && menuListRef.current.contains(event.target);

      if (!isInsideContainer && !isInsideMenuList) {
        setIsOpen(false);
        setSearch("");
      }
    };

    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("touchstart", handleOutsideClick);

    const handleScroll = (event) => {
      if (menuListRef.current && !menuListRef.current.contains(event.target)) {
        setIsOpen(false);
        setSearch("");
      }
    };

    window.addEventListener("scroll", handleScroll, true);

    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("touchstart", handleOutsideClick);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [isOpen]);

  // Debug: log options and state when opened for runtime inspection
  useEffect(() => {
    if (isOpen) {
      try {
        // limit output size
        // debug removed
      } catch (e) {
        // ignore
      }
    }
  }, [isOpen, options]);

  

  // Automatically get isInvalid from FormControl
  const formControl = useFormControlContext();
  const isInvalid = formControl?.isInvalid ?? false;
  const themeStyles = getStyles("select");
  const focusColor = themeStyles.focusBorderColor;
  const isEditable = !isdisabled && !isReadOnly;
  const focusRing = { borderColor: focusColor, boxShadow: `0 0 0 1px ${focusColor}` };

  // Server matches for the text typed: { term, ids } (only with onSearch)
  const [remoteHits, setRemoteHits] = useState(null);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const term = search.trim();
    if (!onSearch || term.length < 2) return undefined;
    let active = true;
    const t = setTimeout(() => {
      setSearching(true);
      Promise.resolve(onSearch(term))
        .then((ids) => { if (active && Array.isArray(ids)) setRemoteHits({ term, ids: new Set(ids.map(String)) }); })
        .catch(() => {})
        .finally(() => { if (active) setSearching(false); });
    }, 300);
    return () => { active = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const filteredOptions = useMemo(() => {
    if (!options) return [];
    if (!search || !search.trim()) return options;
    const hits = remoteHits && remoteHits.term === search.trim() ? remoteHits.ids : null;
    const searchWords = search.toLowerCase().replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const searchAlphaWords = search.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);

    return options.filter((opt) => {
      const label = opt?.label || "";
      const searchText = opt?.searchText || "";
      const valueText = String(opt?.value || "");
      const extraText = Object.keys(opt || {}).reduce((acc, key) => {
        if (key === 'label' || key === 'value' || key === 'searchText') return acc;
        const val = opt[key];
        return acc + ' ' + (typeof val === 'string' ? val : String(val));
      }, '');

      const subText = Array.isArray(opt?.subOptions)
        ? opt.subOptions.map((s) => `${s.label} ${s.value}`).join(' ')
        : '';

      const combinedRaw = `${label} ${searchText} ${valueText} ${extraText} ${subText}`.toLowerCase();
      const spaceNorm = combinedRaw.replace(/\s+/g, " ");
      const alphaNorm = combinedRaw.replace(/[^a-z0-9]+/g, " ");

      const matchSpace = searchWords.every((word) => spaceNorm.includes(word));
      const matchAlpha = searchAlphaWords.length > 0 && searchAlphaWords.every((word) => alphaNorm.includes(word));

      return matchSpace || matchAlpha || (hits ? hits.has(String(opt?.value)) : false);
    });
  }, [options, search, remoteHits]);

  const optionsMap = useMemo(() => {
    const map = new Map();
    options?.forEach((opt) => {
      if (opt?.value != null && opt?.value !== "") {
        map.set(String(opt.value), opt.label);
      }
      if (Array.isArray(opt?.subOptions)) {
        opt.subOptions.forEach((sub) => {
          if (sub?.value != null && sub?.value !== "") {
            map.set(String(sub.value), sub.label);
          }
        });
      }
    });
    return map;
  }, [options]);

  const valueMatches = (a, b) => String(a) === String(b);

  const getLabelForValue = (val, idx) => {
    if (customDisplayLabel) {
      const custom = customDisplayLabel(val);
      if (custom !== undefined && custom !== null && custom !== "") return custom;
    }
    const resolvedLabel = optionsMap.get(String(val)) || initialLabels[idx] || "Unknown";
    if (isOtherOption(val) && otherValue) {
      return `${resolvedLabel}: ${otherValue}`;
    }
    return resolvedLabel;
  };

  const [visibleCount, setVisibleCount] = useState(100);

  useEffect(() => {
    if (!isOpen) {
      setSearch("");
      setVisibleCount(100);
    }
  }, [isOpen]);

  useEffect(() => {
    setVisibleCount(100);
  }, [search]);

  const handleMenuListScroll = (e) => {
    e.stopPropagation();
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollTop + clientHeight >= scrollHeight - 30) {
      setVisibleCount((prev) => prev + 100);
    }
  };

  const displayedOptions = useMemo(() => filteredOptions.slice(0, visibleCount), [filteredOptions, visibleCount]);

  const hasAnySubOptions = useMemo(() => {
    return (displayedOptions || []).some((o) => Array.isArray(o?.subOptions) && o.subOptions.length > 0);
  }, [displayedOptions]);

  const handleSelect = (checked, selectedValue) => {
    const newValue = !checked
      ? value.filter((v) => !valueMatches(v, selectedValue))
      : [...value, selectedValue];
    onChange(newValue);
  };

  const handleParentSelect = (shouldSelect, opt) => {
    const parentVal = String(opt.value);
    const subVals = (opt.subOptions || []).map((s) => String(s.value));
    let nextValue = [...value.map(String)];

    if (shouldSelect) {
      const toAdd = [parentVal, ...subVals];
      toAdd.forEach((v) => {
        if (!nextValue.includes(v)) nextValue.push(v);
      });
    } else {
      const toRemove = new Set([parentVal, ...subVals]);
      nextValue = nextValue.filter((v) => !toRemove.has(v));
    }
    onChange(nextValue);
  };

  const handleChildSelect = (shouldSelect, subOpt, parentOpt) => {
    const subVal = String(subOpt.value);
    const parentVal = String(parentOpt.value);
    const allSubVals = (parentOpt.subOptions || []).map((s) => String(s.value));
    let nextValue = [...value.map(String)];

    if (shouldSelect) {
      if (!nextValue.includes(subVal)) nextValue.push(subVal);
      const allChildrenSelected = allSubVals.every((sv) => nextValue.includes(sv));
      if (allChildrenSelected && !nextValue.includes(parentVal)) {
        nextValue.push(parentVal);
      }
    } else {
      nextValue = nextValue.filter((v) => v !== subVal && v !== parentVal);
    }
    onChange(nextValue);
  };

  const handleSelectAll = () => {
    const selectableValues = options
      .filter((opt) => !excludeFromSelectAll.includes(opt.value))
      .map((opt) => opt.value);

    const allSelectableSelected = selectableValues.every((v) =>
      value.some((selected) => valueMatches(selected, v))
    );

    if (allSelectableSelected) {
      const remainingValues = value.filter(
        (v) => !selectableValues.some((optVal) => valueMatches(v, optVal))
      );
      onChange(remainingValues);
    } else {
      const nextValues = Array.from(new Set([...value, ...selectableValues]));
      onChange(nextValues);
    }
  };

  const isSelectAllChecked =
    options.length > 0 &&
    options
      .filter((opt) => !excludeFromSelectAll.includes(opt.value))
      .every((opt) => value.some((selected) => valueMatches(selected, opt.value)));

  const handleSelectAllConditional = () => {
    const nonNoOptions = options.filter(
      (opt) => (opt?.label || "").toLowerCase() !== "no"
    );

    const allNonNoSelected = nonNoOptions.every((opt) =>
      value.some((selected) => valueMatches(selected, opt.value))
    );

    if (allNonNoSelected) {
      onChange([]);
    } else {
      onChange(nonNoOptions.map((opt) => opt.value));
    }
  };

  const displayValues = useMemo(() => {
    if (!value || value.length === 0) return [];

    const parentValuesWithSubSelections = new Set();
    options?.forEach((opt) => {
      if (Array.isArray(opt?.subOptions) && opt.subOptions.length > 0) {
        const pId = String(opt.value);
        const hasSubSelected = opt.subOptions.some((sub) =>
          value.some((v) => valueMatches(v, sub.value))
        );
        if (hasSubSelected) {
          parentValuesWithSubSelections.add(pId);
        }
      }
    });

    return value.filter((val) => {
      const valStr = String(val);
      if (parentValuesWithSubSelections.has(valStr)) {
        return false;
      }
      return true;
    });
  }, [value, options]);

  const renderChips = (isContained) => {
    if (displayValues.length === 0) return null;

    const sortedValue = [...displayValues].sort((a, b) => {
      const idxA = options?.findIndex((opt) => String(opt.value) === String(a)) ?? -1;
      const idxB = options?.findIndex((opt) => String(opt.value) === String(b)) ?? -1;
      return idxA - idxB;
    });

    return (
      <Box
        display="flex"
        flexDirection="row"
        flexWrap="wrap"
        gap="1"
        w="100%"
        maxH={isContained ? "none" : "120px"}
        overflowY={isContained ? "visible" : "auto"}
        mt={isContained ? 0 : 2}
        p={isContained ? 0 : 1}
        border={!isContained ? "1px solid #e2e8f0" : "none"}
        borderRadius="md"
        bg={!isContained ? "gray.50" : "transparent"}
        sx={{
          "&::-webkit-scrollbar": { width: "4px" },
          "&::-webkit-scrollbar-track": { background: "transparent" },
          "&::-webkit-scrollbar-thumb": {
            background: "#CBD5E0",
            borderRadius: "10px",
          },
        }}
      >
        {sortedValue.map((val, idx) => {
          const label = getLabelForValue(val, idx);
          return (
            <Box
              key={`${val}-${idx}`}
              px={2}
              py={0.5}
              bg="white"
              border="1px solid #e2e8f0"
              fontSize="11px"
              borderRadius="md"
              color="#4C585B"
              wordBreak="break-word"
              maxW="100%"
              minW={0}
              display="inline-flex"
              alignItems="center"
              boxShadow="sm"
            >
              <Text as="span" noOfLines={1}>{label}</Text>
              {!isReadOnly && (
                  <Box
                    as="button"
                    type="button"
                    ml={1}
                    px={1}
                    cursor="pointer"
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const valStr = String(val);
                      if (valStr.includes("__sub_")) {
                        const parentId = valStr.split("__sub_")[0];
                        const parentOpt = options?.find((o) => String(o.value) === parentId);
                        const subOpt = parentOpt?.subOptions?.find((s) => String(s.value) === valStr);
                        if (parentOpt && subOpt) {
                          handleChildSelect(false, subOpt, parentOpt);
                          return;
                        }
                      }
                      const parentOpt = options?.find((o) => String(o.value) === valStr);
                      if (parentOpt && Array.isArray(parentOpt.subOptions) && parentOpt.subOptions.length > 0) {
                        handleParentSelect(false, parentOpt);
                        return;
                      }
                      handleSelect(false, val);
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    onPointerUp={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    _hover={{ color: "red.500", transform: "scale(1.2)" }}
                    transition="all 0.2s"
                    fontWeight="bold"
                    fontSize="14px"
                    lineHeight="1"
                  >
                    ×
                  </Box>
              )}
            </Box>
          );
        })}
      </Box>
    );
  };

  const leaveByTab = (e) => {
    e.preventDefault();
    const trigger = containerRef.current?.querySelector("[aria-haspopup]");
    focusNeighbour(trigger, e.shiftKey);
    setIsOpen(false);
    setSearch("");
  };

  return (
    <Box position="relative" width={w} maxW={maxW} minW={minW} ref={containerRef}>
        <Box
        position="relative"
        width="100%"
        borderRadius={themeStyles.borderRadius || "md"}
        border={isInvalid ? "1px solid red" : (isReadOnly || isdisabled ? "1px solid #CBD5E1" : "1px solid #e2e8f0")}
        boxShadow={isInvalid ? "0px 0px 0px 1px #E53E3E" : ""}
        {...(isOpen && isEditable && !isInvalid ? focusRing : {})}
        sx={isEditable && !isInvalid ? { "&:has([aria-haspopup]:focus-visible)": focusRing } : undefined}
        bg={isReadOnly || isdisabled ? "#E8F0F7" : (buttonProps.bg || "white")}
        height="auto"
        minH={buttonProps.minH || minH}
        display="flex"
        flexDirection="row"
        alignItems="center"
        justifyContent="space-between"
        py={1}
        px={3}
        _hover={{ bg: isReadOnly || isdisabled ? "#E8F0F7" : (buttonProps.bg || "gray.50") }}
        onMouseDownCapture={() => {
          isClickingTrigger.current = true;
        }}
      >
        <Menu 
          isOpen={isOpen} 
          onClose={() => {
            if (isClickingTrigger.current) {
              isClickingTrigger.current = false;
            } else {
              setIsOpen(false);
              setSearch("");
            }
          }} 
          isLazy 
          matchWidth 
          placement={placement}
          flip={false}
          closeOnSelect={false}
          closeOnScroll={true}
          autoSelect={false}
          strategy="fixed"
        >
          <MenuButton
            as={Box}
            position="absolute"
            top={0}
            left={0}
            w="100%"
            h="100%"
            zIndex={1}
            cursor={isdisabled || isReadOnly ? "not-allowed" : "pointer"}
            ref={ref}
            tabIndex={isdisabled || isReadOnly ? -1 : 0}
            borderRadius="inherit"
            outline="none"
            _focus={{ outline: "none", boxShadow: "none" }}
            _focusVisible={{ outline: "none", boxShadow: "none" }}
            aria-invalid={isInvalid}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setIsOpen(true);
              }
            }}
            onClick={(e) => {
              e.stopPropagation();
              if (!isdisabled && !isReadOnly) {
                setIsOpen(!isOpen);
                if (isOpen) setSearch("");
              }
              isClickingTrigger.current = false;
            }}
          />

          {!isdisabled && (
            <PortalWrapper usePortal={usePortal}>
            <MenuList
              ref={(node) => {
                if (node && typeof node.focus === 'function' && !node._focusPatched) {
                  const origFocus = node.focus.bind(node);
                  node.focus = (opts) => origFocus({ preventScroll: true, ...opts });
                  node._focusPatched = true;
                }
                menuListRef.current = node;
              }}
              onMouseEnter={(e) => e.stopPropagation()}
              onMouseMove={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
              onScroll={handleMenuListScroll}
              onKeyDown={(e) => { if (e.key === "Tab") leaveByTab(e); }}
              p={2}
              minW="250px"
              zIndex={1600}
              maxH="300px"
              overflowY="auto"
              overscrollBehavior="contain"
              color="#1A202C"
              sx={{
                "&::-webkit-scrollbar": { width: "4px" },
                "&::-webkit-scrollbar-track": { background: "transparent" },
                "&::-webkit-scrollbar-thumb": {
                  background: "#CBD5E0",
                  borderRadius: "10px",
                },
              }}
              {...menuListProps}
            >
              <CustomInput
                ref={(node) => {
                  if (node && typeof node.focus === 'function' && !node._focusPatched) {
                    const origFocus = node.focus.bind(node);
                    node.focus = (opts) => origFocus({ preventScroll: true, ...opts });
                    node._focusPatched = true;
                  }
                  searchInputRef.current = node;
                }}
                placeholder="Search..."
                value={search}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setSearch(e.target.value)}
                mb={2}
                onKeyDownCapture={(e) => {
                  if (e.key === "Tab") {
                    leaveByTab(e);
                  } else if (e.key === "ArrowDown") {
                    e.preventDefault();
                    e.stopPropagation();
                    setTimeout(() => selectAllRef.current?.focus(), 0);
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    e.stopPropagation();
                    if (displayedOptions.length > 0) {
                      setTimeout(() => itemRefs.current[displayedOptions.length - 1]?.focus(), 0);
                    } else {
                      setTimeout(() => selectAllRef.current?.focus(), 0);
                    }
                  } else if (e.key === "Enter" && filteredOptions.length > 0) {
                    e.preventDefault();
                    e.stopPropagation();
                    const firstOpt = filteredOptions[0];
                    if (firstOpt) {
                      const isChecked = value.some((selected) =>
                        valueMatches(selected, firstOpt.value)
                      );
                      handleSelect(!isChecked, firstOpt.value);
                    }
                  }
                }}
              />
              {/* debug panel removed */}
              {!hideSelectAll && (isNoCondition === false ? (
                <MenuItem
                  onMouseEnter={(e) => e.stopPropagation()}
                  onMouseMove={(e) => e.stopPropagation()}
                  ref={(node) => {
                    if (node) {
                      if (!node._scrollPatched) {
                        node.scrollIntoView = () => {};
                        node._scrollPatched = true;
                      }
                      if (typeof node.focus === 'function' && !node._focusPatched) {
                        const origFocus = node.focus.bind(node);
                        node.focus = (opts) => origFocus({ preventScroll: true, ...opts });
                        node._focusPatched = true;
                      }
                    }
                    selectAllRef.current = node;
                  }}
                  closeOnSelect={false}
                  _hover={{ bg: "#275B9B !important", color: "white !important" }}
                  _focus={{ bg: "#275B9B !important", color: "white !important" }}
                  _active={{ bg: "#275B9B !important", color: "white !important" }}
                  onClick={handleSelectAll}
                  mb={2}
                  onKeyDownCapture={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (onAddNew && !isReadOnly) {
                        setTimeout(() => addNewRef.current?.focus(), 0);
                      } else {
                        setTimeout(() => itemRefs.current[0]?.focus(), 0);
                      }
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      e.stopPropagation();
                      setTimeout(() => searchInputRef.current?.focus(), 0);
                    } else if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      handleSelectAll();
                    }
                  }}
                >
                  <Checkbox
                    size={"sm"}
                    pointerEvents="none"
                    tabIndex={-1}
                    color="inherit"
                    isChecked={isSelectAllChecked}
                    _checked={{
                      "& .chakra-checkbox__control": {
                        bg: "#275B9B",
                        borderColor: "#275B9B",
                        color: "white",
                      },
                    }}
                    sx={{
                      "& .chakra-checkbox__label": {
                        color: "inherit"
                      }
                    }}
                  >
                    Select All
                  </Checkbox>
                </MenuItem>
              ) : (
                <MenuItem
                  onMouseEnter={(e) => e.stopPropagation()}
                  onMouseMove={(e) => e.stopPropagation()}
                  ref={(node) => {
                    if (node) {
                      if (!node._scrollPatched) {
                        node.scrollIntoView = () => {};
                        node._scrollPatched = true;
                      }
                      if (typeof node.focus === 'function' && !node._focusPatched) {
                        const origFocus = node.focus.bind(node);
                        node.focus = (opts) => origFocus({ preventScroll: true, ...opts });
                        node._focusPatched = true;
                      }
                    }
                    selectAllRef.current = node;
                  }}
                  closeOnSelect={false}
                  _hover={{ bg: "#275B9B !important", color: "white !important" }}
                  _focus={{ bg: "#275B9B !important", color: "white !important" }}
                  _active={{ bg: "#275B9B !important", color: "white !important" }}
                  onClick={handleSelectAllConditional}
                  mb={2}
                  onKeyDownCapture={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (onAddNew && !isReadOnly) {
                        setTimeout(() => addNewRef.current?.focus(), 0);
                      } else {
                        setTimeout(() => itemRefs.current[0]?.focus(), 0);
                      }
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      e.stopPropagation();
                      setTimeout(() => searchInputRef.current?.focus(), 0);
                    } else if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      handleSelectAllConditional();
                    }
                  }}
                >
                  <Box display="flex" alignItems="center" w="100%">
                    {hasAnySubOptions && <Box w="18px" h="18px" mr={1.5} flexShrink={0} />}
                    <Checkbox
                      size={"sm"}
                      pointerEvents="none"
                      tabIndex={-1}
                      color="inherit"
                      isChecked={options
                        .filter((opt) => (opt?.label || "").toLowerCase() !== "no")
                        .every((opt) =>
                          value.some((selected) => valueMatches(selected, opt.value))
                        )}
                      _checked={{
                        "& .chakra-checkbox__control": {
                          bg: "#275B9B",
                          borderColor: "#275B9B",
                          color: "white",
                        },
                      }}
                      sx={{
                        "& .chakra-checkbox__label": {
                          color: "inherit"
                        }
                      }}
                    >
                      Select All
                    </Checkbox>
                  </Box>
                </MenuItem>
              ))}

              {onAddNew && !isReadOnly && (
                <MenuItem
                  onMouseEnter={(e) => e.stopPropagation()}
                  onMouseMove={(e) => e.stopPropagation()}
                  ref={(node) => {
                    if (node) {
                      if (!node._scrollPatched) {
                        node.scrollIntoView = () => {};
                        node._scrollPatched = true;
                      }
                      if (typeof node.focus === 'function' && !node._focusPatched) {
                        const origFocus = node.focus.bind(node);
                        node.focus = (opts) => origFocus({ preventScroll: true, ...opts });
                        node._focusPatched = true;
                      }
                    }
                    addNewRef.current = node;
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onAddNew();
                    setIsOpen(false);
                    setSearch("");
                  }}
                  onKeyDownCapture={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      e.stopPropagation();
                      onAddNew();
                      setIsOpen(false);
                      setSearch("");
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault();
                      e.stopPropagation();
                      if (displayedOptions.length > 0) {
                        setTimeout(() => itemRefs.current[0]?.focus(), 0);
                      } else {
                        setTimeout(() => searchInputRef.current?.focus(), 0);
                      }
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      e.stopPropagation();
                      setTimeout(() => selectAllRef.current?.focus(), 0);
                    }
                  }}
                  fontSize="xs"
                  color="blue.500"
                  fontWeight="bold"
                  _hover={{ bg: "#275B9B !important", color: "white !important" }}
                  _focus={{ bg: "#275B9B !important", color: "white !important" }}
                  _active={{ bg: "#275B9B !important", color: "white !important" }}
                >
                  + {addNewLabel}
                </MenuItem>
              )}

              {filteredOptions.length > displayedOptions.length && (
                <Box p={1.5} fontSize="xs" color="gray.500" fontStyle="italic" bg="gray.50" mb={2} textAlign="center">
                  Scroll down for more ({displayedOptions.length} of {filteredOptions.length})
                </Box>
              )}

              {displayedOptions?.length > 0 ? (
                displayedOptions.map((opt, index) => {
                    const optVal = typeof opt === "object" && opt !== null ? opt.value : opt;
                    const isOther = isOtherOption(optVal);
                    const subOptions = Array.isArray(opt?.subOptions) ? opt.subOptions : [];
                    const hasSub = subOptions.length > 0;
                    const isExpanded = expandedValues.has(String(opt.value));

                    const allSubSelected = hasSub && subOptions.every((s) => value.some((selected) => valueMatches(selected, s.value)));
                    const someSubSelected = hasSub && subOptions.some((s) => value.some((selected) => valueMatches(selected, s.value)));
                    const isChecked = value.some((selected) => valueMatches(selected, opt.value)) || (hasSub && allSubSelected);
                    const isIndeterminate = !isChecked && someSubSelected;

                    return (
                      <React.Fragment key={opt.value}>
                        <MenuItem
                          closeOnSelect={false}
                          key={`${opt.value}-${index}`}
                          onMouseEnter={(e) => e.stopPropagation()}
                          onMouseMove={(e) => e.stopPropagation()}
                          ref={(node) => {
                            if (node) {
                              if (!node._scrollPatched) {
                                node.scrollIntoView = () => {};
                                node._scrollPatched = true;
                              }
                              if (typeof node.focus === 'function' && !node._focusPatched) {
                                const origFocus = node.focus.bind(node);
                                node.focus = (opts) => origFocus({ preventScroll: true, ...opts });
                                node._focusPatched = true;
                              }
                            }
                            itemRefs.current[index] = node;
                          }}
                          _hover={{ bg: "#275B9B !important", color: "white !important" }}
                          _focus={{ bg: "#275B9B !important", color: "white !important" }}
                          _active={{ bg: "#275B9B !important", color: "white !important" }}
                          onClick={() => {
                            if (hasSub) {
                              handleParentSelect(!isChecked, opt);
                            } else {
                              handleSelect(!isChecked, opt.value);
                            }
                          }}
                          onKeyDownCapture={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.preventDefault();
                              e.stopPropagation();
                              if (hasSub) {
                                handleParentSelect(!isChecked, opt);
                              } else {
                                handleSelect(!isChecked, opt.value);
                              }
                            } else if (e.key === "ArrowDown") {
                              e.preventDefault();
                              e.stopPropagation();
                              if (index === displayedOptions.length - 1) {
                                setTimeout(() => searchInputRef.current?.focus(), 0);
                              } else {
                                setTimeout(
                                  () => itemRefs.current[index + 1]?.focus(),
                                  0
                                );
                              }
                            } else if (e.key === "ArrowUp") {
                              e.preventDefault();
                              e.stopPropagation();
                              if (index === 0) {
                                if (onAddNew && !isReadOnly) {
                                  setTimeout(() => addNewRef.current?.focus(), 0);
                                } else {
                                  setTimeout(() => selectAllRef.current?.focus(), 0);
                                }
                              } else {
                                setTimeout(
                                  () => itemRefs.current[index - 1]?.focus(),
                                  0
                                );
                              }
                            }
                          }}
                        >
                          <Box display="flex" alignItems="center" w="100%">
                            {hasSub ? (
                              <Box
                                as="span"
                                onClick={(e) => toggleExpand(opt.value, e)}
                                onMouseDown={(e) => e.stopPropagation()}
                                cursor="pointer"
                                mr={1.5}
                                w="18px"
                                h="18px"
                                flexShrink={0}
                                display="inline-flex"
                                alignItems="center"
                                justifyContent="center"
                                p={0.5}
                                borderRadius="xs"
                                _hover={{ bg: "rgba(255,255,255,0.25)" }}
                              >
                                {isExpanded ? <ChevronDownIcon w={4} h={4} /> : <ChevronRightIcon w={4} h={4} />}
                              </Box>
                            ) : hasAnySubOptions ? (
                              <Box w="18px" h="18px" mr={1.5} flexShrink={0} />
                            ) : null}
                            <Checkbox
                              size={"sm"}
                              pointerEvents="none"
                              tabIndex={-1}
                              color="inherit"
                              isChecked={isChecked}
                              isIndeterminate={isIndeterminate}
                              _checked={{
                                "& .chakra-checkbox__control": {
                                  bg: "#275B9B",
                                  borderColor: "#275B9B",
                                  color: "white",
                                },
                              }}
                              sx={{
                                "& .chakra-checkbox__label": {
                                  color: "inherit"
                                }
                              }}
                            >
                              {opt.label}
                            </Checkbox>
                          </Box>
                        </MenuItem>
                        {hasSub && isExpanded && subOptions.map((sub, subIdx) => {
                          const isSubChecked = value.some((selected) => valueMatches(selected, sub.value));
                          return (
                            <MenuItem
                              key={`${sub.value}-${subIdx}`}
                              closeOnSelect={false}
                              pl={hasAnySubOptions ? "34px" : 8}
                              py={1.5}
                              onMouseEnter={(e) => e.stopPropagation()}
                              onMouseMove={(e) => e.stopPropagation()}
                              _hover={{ bg: "#275B9B !important", color: "white !important" }}
                              _focus={{ bg: "#275B9B !important", color: "white !important" }}
                              _active={{ bg: "#275B9B !important", color: "white !important" }}
                              onClick={() => handleChildSelect(!isSubChecked, sub, opt)}
                              onKeyDownCapture={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  handleChildSelect(!isSubChecked, sub, opt);
                                }
                              }}
                            >
                              <Checkbox
                                size={"sm"}
                                pointerEvents="none"
                                tabIndex={-1}
                                color="inherit"
                                isChecked={isSubChecked}
                                _checked={{
                                  "& .chakra-checkbox__control": {
                                    bg: "#275B9B",
                                    borderColor: "#275B9B",
                                    color: "white",
                                  },
                                }}
                                sx={{
                                  "& .chakra-checkbox__label": {
                                    color: "inherit",
                                    fontSize: "11px",
                                  }
                                }}
                              >
                                {sub.label}
                              </Checkbox>
                            </MenuItem>
                          );
                        })}
                        {isOther && isChecked && onOtherValueChange !== undefined && (
                        <Box
                          px={3}
                          py={2.5}
                          mt={1}
                          mb={2}
                          bg="#F8FAFC"
                          border="1px solid"
                          borderColor="#E2E8F0"
                          borderRadius="md"
                          onClick={(e) => e.stopPropagation()}
                          onMouseDown={(e) => e.stopPropagation()}
                          onPointerDown={(e) => e.stopPropagation()}
                        >
                          <Input
                            ref={(node) => {
                              if (node) {
                                if (!node.dataset.autoScrolled) {
                                  node.dataset.autoScrolled = "true";
                                  setTimeout(() => {
                                    if (menuListRef.current) {
                                      menuListRef.current.scrollTop = menuListRef.current.scrollHeight;
                                    }
                                    if (!isReadOnly) {
                                      try { node.focus({ preventScroll: true }); } catch (_) {}
                                    }
                                  }, 60);
                                }
                              }
                            }}
                            placeholder={otherPlaceholder || "Please specify"}
                            value={otherValue || ""}
                            size="sm"
                            h="30px"
                            bg="white"
                            borderColor="#CBD5E1"
                            _hover={{ borderColor: "#94A3B8" }}
                            _focus={{ borderColor: "#275B9B", boxShadow: "0 0 0 1px #275B9B" }}
                            borderRadius="md"
                            fontSize="12px"
                            isReadOnly={isReadOnly}
                            onChange={(e) => {
                              onOtherValueChange(e.target.value);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Tab") { leaveByTab(e); return; }
                              e.stopPropagation();
                            }}
                          />
                        </Box>
                      )}
                    </React.Fragment>
                  );
                })
              ) : isLoading || searching ? (
                <Box p={3} textAlign="center">
                  <Spinner size="sm" color="blue.500" mr={2} />
                  <Text as="span" fontSize="xs" color="gray.500">Loading...</Text>
                </Box>
              ) : (
                <DropdownEmpty>{noOptionsMessage}</DropdownEmpty>
              )}

              {optionFooter && (
                <Box
                  px={2}
                  pt={2}
                  mt={1}
                  borderTop="1px solid"
                  borderColor="gray.100"
                  onMouseDown={(e) => e.stopPropagation()}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => e.stopPropagation()}
                >
                  {typeof optionFooter === "function" ? optionFooter(value) : optionFooter}
                </Box>
              )}
            </MenuList>
            </PortalWrapper>
          )}
        </Menu>

        {/* Chips wrapper */}
        <Box
          flex="1"
          minW={0}
          display="flex"
          flexDirection="row"
          flexWrap="wrap"
          pointerEvents="auto"
          zIndex={2}
          cursor={isdisabled || isReadOnly ? "not-allowed" : "pointer"}
          onClick={(e) => {
            e.stopPropagation();
            if (!isdisabled && !isReadOnly) {
              setIsOpen(!isOpen);
            }
            isClickingTrigger.current = false;
          }}
        >
          {value.length > 0 && !chipsOutside ? (
            renderChips(true)
          ) : (
            <Text color={"#4C585B"} fontWeight={"thin"} fontSize="xs" lineHeight="normal" pointerEvents="none">
              {value.length > 0 ? `${value.length} selected` : placeholder}
            </Text>
          )}
        </Box>

        {/* Chevron */}
        <Box 
          display="flex" 
          alignItems="center" 
          pl={1} 
          color="gray.500" 
          zIndex={2}
          aria-invalid={isInvalid} 
          pointerEvents="auto" 
          cursor={isdisabled || isReadOnly ? "not-allowed" : "pointer"} 
          onClick={(e) => { 
            e.stopPropagation(); 
            if (!isdisabled && !isReadOnly) {
              setIsOpen(!isOpen); 
              if (isOpen) setSearch("");
            }
            isClickingTrigger.current = false;
          }}
        >
          <ChevronDownIcon />
        </Box>
      </Box>

      {chipsOutside && renderChips(false)}
    </Box>
  );
});

export default CustomMultiSelect;
