//RepeatJobSetupModal.jsx//
import React, { useState, useEffect, useMemo, useRef, useCallback, forwardRef } from "react";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Button,
  FormControl,
  VStack,
  HStack,
  Text,
  Spinner,
  SimpleGrid,
  Box,
  Input,
  InputGroup,
  InputRightElement,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  Flex,
  FormErrorMessage,
} from "@chakra-ui/react";
import { ChevronDownIcon, CalendarIcon } from "@chakra-ui/icons";
import { BiRevision, BiCheckCircle, BiHistory } from "react-icons/bi";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../../shared/components/forms/CustomInput";
import CustomButton from "../../../../../shared/components/forms/CustomButton";
import { apiClient } from "../../../../../api";
import { toDisplayDate, toStateDate, getToday } from "../../../../../utils/dateUtils";
import { focusNeighbour } from "../../../../../utils/focusMove";
import DropdownEmpty from "../../../../../shared/components/forms/DropdownEmpty";
import { useTheme } from "../../../../../Admin/context/ThemeContext";
import { RateGsmChangeReasonModal } from "../../../../../shared/components/modals";
import ProductRateGsmHistoryModal from "./ProductRateGsmHistoryModal";

// Global in-memory cache for master dropdowns (60-minute TTL)
const masterCache = {
  data: null,
  timestamp: 0,
};
const CACHE_TTL_MS = 60 * 60 * 1000;

// Utility functions
const extractArray = (res) => {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (Array.isArray(res?.data)) return res.data;
  if (Array.isArray(res?.data?.data)) return res.data.data;
  if (Array.isArray(res?.data?.data?.data)) return res.data.data.data;
  return [];
};

const normalizeId = (id) => {
  if (!id) return "";
  if (typeof id === "object") return String(id._id || id.id || "");
  return String(id);
};

/**
 * Optimized Searchable Select Component
 * High-performance virtualized rendering for 1000+ items
 */
const InlineSearchSelect = React.memo(
  forwardRef(({ options = [], value, onChange, placeholder, isReadOnly, isInvalid, isLoading = false }, ref) => {
    const [searchTerm, setSearchTerm] = useState("");
    const [isOpen, setIsOpen] = useState(false);
    const [visibleCount, setVisibleCount] = useState(60);
    const initialFocusRef = useRef(null);
    const menuListRef = useRef(null);
    const menuButtonRef = useRef(null);
    // The button is also given to the parent's ref (the popup focuses it when its field is missing)
    const setButtonRef = useCallback((node) => {
      menuButtonRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    }, [ref]);
    // Focused, or open: the border and ring of the focused text boxes, from the same setting (styles/style.js, select.focusBorderColor).
    // A field marked invalid stays red
    const { getStyles } = useTheme();
    const focusColor = getStyles("select").focusBorderColor;
    const focusStyle = isInvalid ? undefined : { borderColor: focusColor, boxShadow: `0 0 0 1px ${focusColor}`, outline: "none" };

    useEffect(() => {
      setVisibleCount(60);
    }, [searchTerm, isOpen]);

    const handleListScroll = useCallback((e) => {
      const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
      if (scrollTop + clientHeight >= scrollHeight - 30) {
        setVisibleCount((prev) => prev + 60);
      }
    }, []);

    const filteredOptions = useMemo(() => {
      if (!searchTerm.trim()) return options;
      const searchWords = searchTerm.toLowerCase().replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
      return options.filter((opt) => {
        const labelNorm = String(opt.label || "").toLowerCase().replace(/\s+/g, " ");
        return searchWords.every((word) => labelNorm.includes(word));
      });
    }, [options, searchTerm]);

    const displayedOptions = useMemo(() => {
      const selectedOpt = value ? filteredOptions.find((opt) => opt.value === value) : null;
      const rest = value ? filteredOptions.filter((opt) => opt.value !== value) : filteredOptions;
      const sliced = rest.slice(0, visibleCount);
      return selectedOpt && !sliced.some((opt) => opt.value === selectedOpt.value)
        ? [selectedOpt, ...sliced]
        : sliced;
    }, [filteredOptions, value, visibleCount]);

    const selectedOption = useMemo(
      () => options.find((opt) => String(opt.value) === String(value)),
      [options, value]
    );

    const displayLabel = selectedOption ? selectedOption.label : placeholder;

    const handleClose = useCallback(() => {
      setIsOpen(false);
      setSearchTerm("");
    }, []);

    return (
      <Menu
        isOpen={isOpen}
        onOpen={() => setIsOpen(true)}
        onClose={handleClose}
        closeOnSelect={false}
        initialFocusRef={initialFocusRef}
        matchWidth
        placement="bottom-start"
        gutter={1}
      >
        <MenuButton
          ref={setButtonRef}
          as={Button}
          isDisabled={isReadOnly}
          width="100%"
          height="1.5rem"
          fontSize="0.75rem"
          fontWeight="normal"
          px={2}
          variant="outline"
          borderColor={isInvalid ? "red.500" : "#e2e8f0"}
          _hover={{ borderColor: isReadOnly ? "#e2e8f0" : "#275B9B" }}
          _active={{ bg: "transparent" }}
          _focusVisible={focusStyle}
          _expanded={focusStyle}
          bg={isReadOnly ? "gray.50" : "transparent"}
          color={isReadOnly ? "gray.800" : selectedOption ? "black" : "#485153ff"}
          opacity={1}
          _disabled={{
            opacity: 1,
            color: "gray.800",
            bg: "gray.50",
            borderColor: "gray.200",
            cursor: "not-allowed",
          }}
          cursor={isReadOnly ? "not-allowed" : "pointer"}
          position="relative"
        >
                      <Flex align="center" width="100%" pr={6}>
              <Text isTruncated>
                {displayLabel}
              </Text>
            </Flex>
          <Box
            position="absolute"
            right="0.5rem"
            top="50%"
            transform="translateY(-50%)"
            pointerEvents="none"
            display="flex"
            alignItems="center"
            justifyContent="center"
            opacity={0.7}
          >
            <ChevronDownIcon fontSize="18px" />
          </Box>
        </MenuButton>

        <MenuList
          ref={menuListRef}
          onKeyDown={(e) => {
            // Tab in the open list (the search box or an option): Chakra's menu blocks it, so the list closes and focus moves to
            // the next field (Shift+Tab: the previous one) as Tab would. Focus goes first: Chakra then leaves it where it is
            if (e.key === "Tab") {
              e.preventDefault();
              focusNeighbour(menuButtonRef.current, e.shiftKey);
              handleClose();
            }
          }}
          minW="100%"
          maxH="190px"
          p={1.5}
          zIndex={2000}
          boxShadow="lg"
          borderColor="gray.200"
          overflow="hidden"
        >
          <Input
            ref={initialFocusRef}
            placeholder="Search..."
            size="xs"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            mb={1}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                e.stopPropagation();
                const items = menuListRef.current?.querySelectorAll("[role='menuitem']");
                if (items && items.length > 0) {
                  const idx = e.key === "ArrowDown" ? 0 : items.length - 1;
                  items[idx]?.focus();
                }
              }
              if (e.key === "Enter" && filteredOptions.length > 0) {
                e.preventDefault();
                onChange(filteredOptions[0].value);
                handleClose();
              }
            }}
          />
          <VStack align="stretch" spacing={0} maxH="135px" overflowY="auto" onScroll={handleListScroll}>
            {displayedOptions.length > 0 ? (
              <>
                {displayedOptions.map((opt, index) => {
                  const isSelected = String(opt.value) === String(value);
                  return (
                    <MenuItem
                      key={opt.value}
                      fontSize="0.75rem"
                      py={1.5}
                      px={2}
                      bg={isSelected ? "blue.50" : "transparent"}
                      fontWeight={isSelected ? "bold" : "normal"}
                      color={isSelected ? "#275B9B" : "gray.800"}
                      onClick={() => {
                        onChange(opt.value);
                        handleClose();
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onChange(opt.value);
                          handleClose();
                        } else if (e.key === "ArrowDown") {
                          e.preventDefault();
                          const items = menuListRef.current?.querySelectorAll("[role='menuitem']");
                          if (items && items[index + 1]) items[index + 1].focus();
                        } else if (e.key === "ArrowUp") {
                          e.preventDefault();
                          if (index === 0) {
                            initialFocusRef.current?.focus();
                          } else {
                            const items = menuListRef.current?.querySelectorAll("[role='menuitem']");
                            if (items && items[index - 1]) items[index - 1].focus();
                          }
                        }
                      }}
                      _hover={{ bg: "#275B9B", color: "white" }}
                      _focus={{ bg: "#275B9B", color: "white" }}
                    >
                      <Text isTruncated w="100%">
                          {opt.label}
                        </Text>
                    </MenuItem>
                  );
                })}
                {filteredOptions.length > displayedOptions.length && (
                  <Box p={1.5} textAlign="center" bg="gray.50" borderTop="1px solid" borderColor="gray.100">
                    <Text fontSize="0.7rem" color="gray.500" fontStyle="italic">
                      Scroll down for more ({displayedOptions.length} of {filteredOptions.length})
                    </Text>
                  </Box>
                )}
              </>
            ) : isLoading ? (
              <Box p={3} textAlign="center">
                <Spinner size="xs" color="blue.500" mr={2} />
                <Text as="span" fontSize="xs" color="gray.500">Loading...</Text>
              </Box>
            ) : (
              <DropdownEmpty />
            )}
          </VStack>
        </MenuList>
      </Menu>
    );
  })
);

/**
 * Repeat Job Setup Modal Component
 * Fast cached data loading & instant specifications pre-filling
 */
export default function RepeatJobSetupModal({ isOpen, onClose, onProceed }) {
  const dateInputRef = useRef(null);
  const [date, setDate] = useState(() => getToday());

  const todayStr = useMemo(() => getToday(), []);
  const sixDaysAgoStr = useMemo(() => {
    const sixDaysAgo = new Date();
    sixDaysAgo.setDate(sixDaysAgo.getDate() - 5);
    return `${sixDaysAgo.getFullYear()}-${String(sixDaysAgo.getMonth() + 1).padStart(2, "0")}-${String(sixDaysAgo.getDate()).padStart(2, "0")}`;
  }, []);

  const dateError = useMemo(() => {
    if (!date) return "Date is required.";
    if (typeof date === "string" && date.includes("/")) {
      return "Please enter a valid date (DD/MM/YYYY).";
    }
    const dateObj = new Date(date);
    const year = dateObj.getFullYear();
    if (isNaN(year)) return "Please enter a valid date (DD/MM/YYYY).";
    if (year < 2000 || year > 2099) return "Invalid year.";

    const todayEnd = new Date();
    todayEnd.setHours(23, 59, 59, 999);

    const sixDaysAgo = new Date();
    sixDaysAgo.setDate(sixDaysAgo.getDate() - 5);
    const validationSixDaysAgoStr = `${sixDaysAgo.getFullYear()}-${String(sixDaysAgo.getMonth() + 1).padStart(2, "0")}-${String(sixDaysAgo.getDate()).padStart(2, "0")}`;
    const sixDaysAgoStart = new Date(validationSixDaysAgoStr);
    sixDaysAgoStart.setHours(0, 0, 0, 0);

    if (dateObj > todayEnd) {
      return "Future dates are not allowed.";
    }
    if (dateObj < sixDaysAgoStart) {
      return "Order Date must be within the last 6 days from the current date.";
    }
    return "";
  }, [date]);

  // Master Data Lists
  const [products, setProducts] = useState([]);
  const [clients, setClients] = useState([]);
  const [categories, setCategories] = useState([]);
  const [paperTypes, setPaperTypes] = useState([]);

  // Form State
  const [selectedProductId, setSelectedProductId] = useState("");
  const [selectedCategoryId, setSelectedCategoryId] = useState("");
  const [selectedClientId, setSelectedClientId] = useState("");
  const [selectedPaperTypeId, setSelectedPaperTypeId] = useState("");
  const [selectedPaperTypeLabel, setSelectedPaperTypeLabel] = useState("");
  const [gsm, setGsm] = useState("");
  const [artWorkNumber, setArtWorkNumber] = useState("");
  const [repeatArtworks, setRepeatArtworks] = useState([]);

  // New Requested Fields
  const [totalQuantity, setTotalQuantity] = useState("");
  const [size, setSize] = useState("");
  const [dimensions, setDimensions] = useState({ length: "", width: "", height: "" });
  const [rate, setRate] = useState("");
  const [rateBaseline, setRateBaseline] = useState("");
  const [gsmBaseline, setGsmBaseline] = useState("");
  const [jobCardNo, setJobCardNo] = useState("");
  const [repeatJobCards, setRepeatJobCards] = useState([]);
  const [isRateModalOpen, setIsRateModalOpen] = useState(false);
  const [isGsmModalOpen, setIsGsmModalOpen] = useState(false);
  const [isHistoryModalOpen, setIsHistoryModalOpen] = useState(false);
  const [historyType, setHistoryType] = useState("all");
  const [rateChangeInfo, setRateChangeInfo] = useState(null);
  const [gsmChangeInfo, setGsmChangeInfo] = useState(null);
  const isClosingModalRef = useRef(false);

  // A missing or wrong field is said under the field, in red, never in a browser alert (frontend/docs/ui-standard.md §5). It shows once
  // Proceed has been pressed, or once the field has been left; the main form checks the same things again
  const [submitted, setSubmitted] = useState(false);
  const [gsmLeft, setGsmLeft] = useState(false);
  const [qtyLeft, setQtyLeft] = useState(false);
  const productRef = useRef(null);
  const gsmRef = useRef(null);
  const qtyRef = useRef(null);
  const gsmProblem = !gsm ? "" : Number(gsm) < 1 ? "GSM must be more than 0." : Number(gsm) < 10 ? "GSM must be at least 2 digits." : "";
  const qtyProblem = !totalQuantity ? "" : Number(totalQuantity) < 1 ? "Total Quantity must be more than 0." : "";
  const productError = submitted && !selectedProductId ? "Product is required." : "";
  const gsmError = submitted || gsmLeft ? gsmProblem : "";
  const qtyError = submitted || qtyLeft ? qtyProblem : "";

  const selectedProduct = useMemo(() => {
    return products.find((p) => String(p._id || p.id) === String(selectedProductId)) || null;
  }, [products, selectedProductId]);

  const handleOpenHistoryModal = (type = "all") => {
    // The History buttons are shown only once a product is chosen
    if (!selectedProductId) return;
    setHistoryType(type);
    setIsHistoryModalOpen(true);
  };

  const getRateNum = (val) => {
    if (val !== null && val !== undefined && val !== "") {
      const n = Number(val);
      return isNaN(n) ? null : n;
    }
    return null;
  };

  const getGsmNum = (val) => {
    if (val !== null && val !== undefined && val !== "") {
      const n = Number(val);
      return isNaN(n) ? null : n;
    }
    return null;
  };

  const handleRateBlur = () => {
    if (!selectedProductId || isClosingModalRef.current) return;
    if (rate !== "") {
      const parts = rate.split(".");
      if (parts.length > 1) {
        let dec = parts[1];
        if (dec.length === 1) dec += "0";
        setRate(parts[0] + "." + dec);
      }
    }

    const baseRateNum = getRateNum(rateBaseline);
    const currRateNum = getRateNum(rate);
    const hasBaselineRate = baseRateNum !== null && baseRateNum > 0;
    const hasCurrentRate = currRateNum !== null && currRateNum > 0;
    const isChanged = hasBaselineRate && hasCurrentRate && (baseRateNum !== currRateNum);

    if (isChanged) {
      if (!rateChangeInfo || rateChangeInfo.confirmedForValue !== currRateNum) {
        setIsRateModalOpen(true);
      }
    } else {
      if (rateChangeInfo) {
        setRateChangeInfo(null);
      }
    }
  };

  const handleCancelRateModal = () => {
    isClosingModalRef.current = true;
    setIsRateModalOpen(false);
    setRate(rateBaseline !== null && rateBaseline !== undefined ? String(rateBaseline) : "");
    setRateChangeInfo(null);
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };

  const handleConfirmRateModal = (data) => {
    isClosingModalRef.current = true;
    setIsRateModalOpen(false);
    setRateChangeInfo({
      reason: data.reason,
      effectiveDate: data.effectiveDate,
      confirmedForValue: getRateNum(rate),
    });
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };

  const handleGsmBlur = () => {
    if (!selectedProductId || isClosingModalRef.current) return;
    // A wrong GSM is said under the field first; the reason for a change is asked only for a GSM that can be used
    setGsmLeft(true);
    if (gsmProblem) return;
    const baseGsmNum = getGsmNum(gsmBaseline);
    const currGsmNum = getGsmNum(gsm);
    const hasBaselineGsm = baseGsmNum !== null && baseGsmNum > 0;
    const hasCurrentGsm = currGsmNum !== null && currGsmNum > 0;
    const isChanged = hasBaselineGsm && hasCurrentGsm && (baseGsmNum !== currGsmNum);

    if (isChanged) {
      if (!gsmChangeInfo || gsmChangeInfo.confirmedForValue !== currGsmNum) {
        setIsGsmModalOpen(true);
      }
    } else {
      if (gsmChangeInfo) {
        setGsmChangeInfo(null);
      }
    }
  };

  const handleCancelGsmModal = () => {
    isClosingModalRef.current = true;
    setIsGsmModalOpen(false);
    setGsm(gsmBaseline !== null && gsmBaseline !== undefined ? String(gsmBaseline) : "");
    setGsmChangeInfo(null);
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };

  const handleConfirmGsmModal = (data) => {
    isClosingModalRef.current = true;
    setIsGsmModalOpen(false);
    setGsmChangeInfo({
      reason: data.reason,
      effectiveDate: data.effectiveDate,
      confirmedForValue: getGsmNum(gsm),
    });
    setTimeout(() => {
      isClosingModalRef.current = false;
    }, 200);
  };

  // Sync individual dimensions whenever size string changes
  useEffect(() => {
    if (size) {
      const parts = String(size).split(/x|X/).map((p) => p.trim());
      setDimensions({
        length: parts[0] || "",
        width: parts[1] || "",
        height: parts[2] || "",
      });
    } else {
      setDimensions({ length: "", width: "", height: "" });
    }
  }, [size]);

  // Dynamic 3D vs 2D size determination based on fetched size string, height, or category name
  const isThreeDimensional = useMemo(() => {
    // 1. If explicit size string is present:
    if (size && String(size).trim() !== "") {
      const parts = String(size).split(/x|X/).map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 3) return true;
      if (parts.length === 2) return false;
    }

    // 2. If user manually entered a height value:
    if (dimensions.height && String(dimensions.height).trim() !== "") {
      return true;
    }

    // 3. Category based determination:
    const cat = categories.find((c) => String(c._id || c.id) === String(selectedCategoryId));
    const catName = (cat?.categoryName || cat?.name || "").toLowerCase();

    if (["label", "sticker", "leaflet", "paper", "sheet", "poster"].some((k) => catName.includes(k))) {
      return false;
    }
    if (["box", "catch cover", "carton", "corrugated", "pouch", "3d"].some((k) => catName.includes(k))) {
      return true;
    }

    return true;
  }, [size, dimensions.height, categories, selectedCategoryId]);

  const handleDimensionChange = (field, val) => {
    const cleanVal = val.replace(/[^0-9.]/g, "");
    const newDims = { ...dimensions, [field]: cleanVal };
    setDimensions(newDims);

    let newSizeStr = "";
    if (newDims.length || newDims.width || newDims.height) {
      if (isThreeDimensional) {
        newSizeStr = `${newDims.length}x${newDims.width}${newDims.height ? `x${newDims.height}` : ""}`;
      } else {
        newSizeStr = `${newDims.length}x${newDims.width}`;
      }
    }
    setSize(newSizeStr);
  };

  // Field ReadOnly/Disabled Flags matching OrderReceivedForm.jsx
  const [isClientDisabled, setIsClientDisabled] = useState(false);
  const [isGsmDisabled, setIsGsmDisabled] = useState(false);

  // Loaders & Notifications
  const [isLoadingMasterData, setIsLoadingMasterData] = useState(false);
  const [autoFetchMsg, setAutoFetchMsg] = useState("");

  // Load master data with instant caching
  useEffect(() => {
    if (!isOpen) return;

    setDate(getToday());
    setSelectedProductId("");
    setSelectedCategoryId("");
    setSelectedClientId("");
    setSelectedPaperTypeId("");
    setGsm("");
    setGsmBaseline("");
    setArtWorkNumber("");
    setRepeatArtworks([]);
    setTotalQuantity("");
    setSize("");
    setRate("");
    setRateBaseline("");
    setJobCardNo("");
    setRepeatJobCards([]);
    setAutoFetchMsg("");
    setRateChangeInfo(null);
    setGsmChangeInfo(null);
    setIsRateModalOpen(false);
    setIsGsmModalOpen(false);
    setSubmitted(false);
    setGsmLeft(false);
    setQtyLeft(false);

    const fetchMasterData = async () => {
      setIsLoadingMasterData(true);
      try {
        const [prodRes, clientRes, catRes, paperRes] = await Promise.all([
          apiClient.get("/product?status=1&limit=10000&select=productName,productCode,category,client,paperType,gsm,size,sizeInMm,rate"),
          apiClient.get("/client?status=1&limit=10000&select=clientName,name"),
          apiClient.get("/category?status=1&limit=5000&select=name,categoryName"),
          apiClient.get("/paper-type?status=1&limit=10000&select=name,paperTypeName"),
        ]);

        const freshProducts = extractArray(prodRes);
        const freshClients = extractArray(clientRes);
        const freshCategories = extractArray(catRes);
        const freshPaperTypes = extractArray(paperRes);

        setProducts(freshProducts);
        setClients(freshClients);
        setCategories(freshCategories);
        setPaperTypes(freshPaperTypes);
      } catch (err) {
        console.error("Failed to load master data for Repeat Job setup modal:", err);
      } finally {
        setIsLoadingMasterData(false);
      }
    };

    fetchMasterData();
  }, [isOpen]);

  // Pre-computed dropdown options for high performance
  const productOptions = useMemo(
    () =>
      products.map((p) => ({
        value: normalizeId(p._id || p.id),
        label: p.productCode ? `${p.productCode} - ${p.productName}` : p.productName,
      })),
    [products]
  );

  const categoryOptions = useMemo(
    () =>
      categories.map((c) => ({
        value: normalizeId(c._id || c.id),
        label: c.name || c.categoryName || "",
      })),
    [categories]
  );

  const clientOptions = useMemo(
    () =>
      clients.map((c) => ({
        value: normalizeId(c._id || c.id),
        label: c.clientName || c.name || "",
      })),
    [clients]
  );

  const paperTypeOptions = useMemo(
    () =>
      paperTypes.map((pt) => ({
        value: normalizeId(pt._id || pt.id),
        label: pt.paperTypeName || pt.name || "",
      })),
    [paperTypes]
  );

  // Fast Product Selection Handler (Instant Local Pre-fill + Async Background History Fetch)
  const handleProductSelect = useCallback(
    async (prodId) => {
      setSelectedProductId(prodId);
      setRepeatArtworks([]);
      setRepeatJobCards([]);
      setAutoFetchMsg("");

      if (!prodId) {
        setSelectedCategoryId("");
        setSelectedClientId("");
        setSelectedPaperTypeId("");
        setGsm("");
        setArtWorkNumber("");
        setTotalQuantity("");
        setSize("");
        setRate("");
        setJobCardNo("");
        setIsClientDisabled(false);
        setIsGsmDisabled(false);
        return;
      }

      // 1. INSTANT 0ms pre-fill from already loaded products in memory
      const foundLocalProd = products.find((p) => String(normalizeId(p._id || p.id)) === String(prodId));
      if (foundLocalProd) {
        const catId = normalizeId(foundLocalProd.category);
        if (catId) setSelectedCategoryId(catId);

        const cliId = normalizeId(foundLocalProd.client);
        if (cliId) {
          setSelectedClientId(cliId);
          setIsClientDisabled(true);
        } else {
          setIsClientDisabled(false);
        }

        const papId = normalizeId(foundLocalProd.paperType);
        if (papId) setSelectedPaperTypeId(papId);

        if (foundLocalProd.gsm !== undefined && foundLocalProd.gsm !== null && foundLocalProd.gsm !== "") {
          const cleanLocalGsm = String(foundLocalProd.gsm).replace(/\D/g, "").slice(0, 3);
          setGsm(cleanLocalGsm);
          setGsmBaseline(cleanLocalGsm);
        }
        setIsGsmDisabled(false);

        if (foundLocalProd.size || foundLocalProd.sizeInMm) {
          setSize(String(foundLocalProd.size || foundLocalProd.sizeInMm));
        }
        if (foundLocalProd.rate !== undefined && foundLocalProd.rate !== null && foundLocalProd.rate !== "") {
          let val = String(foundLocalProd.rate).replace(/[^0-9.]/g, "");
          const parts = val.split(".");
          let formatted = parts[0];
          if (parts.length > 1) {
            let dec = parts.slice(1).join("").slice(0, 2);
            if (dec.length === 1) dec += "0";
            formatted += "." + dec;
          }
          setRate(formatted);
          setRateBaseline(formatted);
        }
      }

      // 2. Fast non-blocking background history fetch across all collections
      try {
        const [prodRes, artWorkRes, sobRes, orderRes, jsRes] = await Promise.all([
          apiClient.get(`/product/${prodId}`).catch(() => null),
          apiClient.get(`/art-work?filter={"product":"${prodId}"}&limit=10&sort=-createdAt`).catch(() => null),
          apiClient.get(`/sales-order-booking?filter={"product":"${prodId}"}&limit=10&sort=-createdAt`).catch(() => null),
          apiClient.get(`/order-received?filter={"$or":[{"product":"${prodId}"},{"products":"${prodId}"}]}&limit=10&sort=-createdAt`).catch(() => null),
          apiClient.get(`/job-sheet-preparation?filter={"productId":"${prodId}"}&limit=10&sort=-createdAt`).catch(() => null),
        ]);

        const prodData = prodRes?.data?.data || prodRes?.data || prodRes;
        const artWorkList = extractArray(artWorkRes);
        const sobList = extractArray(sobRes);
        const orderList = extractArray(orderRes);
        const jsList = extractArray(jsRes);

        // Fill paperType if missing locally
        const rawPaperCand = foundLocalProd?.paperType || prodData?.paperType || orderList.find((o) => o.paperType)?.paperType || sobList.find((s) => s.paperType)?.paperType || artWorkList.find((a) => a.paperType)?.paperType;
        if (rawPaperCand) {
          const normCand = normalizeId(rawPaperCand);
          const candLabel = typeof rawPaperCand === "object" ? (rawPaperCand.name || rawPaperCand.paperTypeName || "") : (typeof rawPaperCand === "string" && !/^[0-9a-fA-F]{24}$/.test(rawPaperCand) ? rawPaperCand : "");
          const matchedPt = paperTypes.find(
            (pt) =>
              String(pt._id) === String(normCand) ||
              String(pt.id) === String(normCand) ||
              (pt.name || "").trim().toLowerCase() === String(normCand).trim().toLowerCase() ||
              (pt.paperTypeName || "").trim().toLowerCase() === String(normCand).trim().toLowerCase()
          );
          if (matchedPt) {
            setSelectedPaperTypeId(String(matchedPt._id || matchedPt.id));
            setSelectedPaperTypeLabel(matchedPt.name || matchedPt.paperTypeName || "");
          } else {
            if (normCand) setSelectedPaperTypeId(normCand);
            if (candLabel) setSelectedPaperTypeLabel(candLabel);
          }
        }

        // Fill client if missing locally
        const orderWithClient = orderList.find((o) => o.client) || sobList.find((s) => s.client) || artWorkList.find((a) => a.client);
        if (orderWithClient) {
          const pastClient = normalizeId(orderWithClient.client);
          if (pastClient) setSelectedClientId(pastClient);
        }

        // Fill category if missing locally
        const orderWithCategory = orderList.find((o) => o.category) || sobList.find((s) => s.category) || artWorkList.find((a) => a.category);
        if (orderWithCategory) {
          const pastCategory = normalizeId(orderWithCategory.category);
          if (pastCategory) setSelectedCategoryId(pastCategory);
        }

        // Sort all history records by date descending (newest first)
        const allHistoryRecords = [...orderList, ...sobList].sort(
          (a, b) => new Date(b.createdAt || b.date || 0) - new Date(a.createdAt || a.date || 0)
        );

        // Fill GSM from fresh master product API data, else local product, else fallback to latest order/SOB
        const masterGsm = (prodData?.gsm !== undefined && prodData?.gsm !== null && prodData?.gsm !== "")
          ? prodData.gsm
          : foundLocalProd?.gsm;
        if (masterGsm !== undefined && masterGsm !== null && masterGsm !== "") {
          const cleanMasterGsm = String(masterGsm).replace(/\D/g, "").slice(0, 3);
          setGsm(cleanMasterGsm);
          setGsmBaseline(cleanMasterGsm);
        } else {
          const latestGsmRecord = allHistoryRecords.find((r) => r.gsm !== undefined && r.gsm !== null && r.gsm !== "");
          if (latestGsmRecord && latestGsmRecord.gsm) {
            const cleanRecGsm = String(latestGsmRecord.gsm).replace(/\D/g, "").slice(0, 3);
            setGsm(cleanRecGsm);
            setGsmBaseline(cleanRecGsm);
          }
        }

        // Fill Total Quantity if missing locally
        const orderWithQty = orderList.find((o) => o.totalQuantity) || sobList.find((s) => s.totalQuantity);
        if (orderWithQty && orderWithQty.totalQuantity) {
          setTotalQuantity(String(orderWithQty.totalQuantity).replace(/\D/g, "").slice(0, 8));
        }

        // Fill Rate from fresh master product API data, else local product, else fallback to latest order/SOB
        const masterRate = (prodData?.rate !== undefined && prodData?.rate !== null && prodData?.rate !== "" && Number(prodData.rate) > 0)
          ? prodData.rate
          : (foundLocalProd?.rate !== undefined && foundLocalProd?.rate !== null && foundLocalProd?.rate !== "" && Number(foundLocalProd.rate) > 0 ? foundLocalProd.rate : null);
        if (masterRate !== undefined && masterRate !== null && masterRate !== "" && Number(masterRate) > 0) {
          let val = String(masterRate).replace(/[^0-9.]/g, "");
          const parts = val.split(".");
          let formatted = parts[0];
          if (parts.length > 1) {
            formatted += "." + parts.slice(1).join("").slice(0, 2);
          }
          setRate(formatted);
          setRateBaseline(formatted);
        } else {
          const latestRateRecord = allHistoryRecords.find((r) => r.rate !== undefined && r.rate !== null && r.rate !== "" && Number(r.rate) > 0);
          if (latestRateRecord && latestRateRecord.rate) {
            let val = String(latestRateRecord.rate).replace(/[^0-9.]/g, "");
            const parts = val.split(".");
            let formatted = parts[0];
            if (parts.length > 1) {
              formatted += "." + parts.slice(1).join("").slice(0, 2);
            }
            setRate(formatted);
            setRateBaseline(formatted);
          }
        }

        // Fill Size if missing locally
        const orderWithSize = prodData?.size || prodData?.sizeInMm || sobList.find((s) => s.sizeInMm || s.size)?.sizeInMm || orderList.find((o) => o.size || o.sizeInMm)?.size;
        if (orderWithSize) {
          setSize(String(orderWithSize));
        }

        // Gather ALL Artwork Numbers
        const rawArtNumbers = [
          prodData?.artWork,
          prodData?.artWorkNumber,
          ...artWorkList.map((a) => a.artWorkNumber || a.artWorkNo),
          ...sobList.map((s) => s.artWorkNumber || s.artWorkNo),
          ...orderList.map((o) => o.artWorkNumber || o.artworkNumber),
        ].filter((a) => a && String(a).trim() !== "");

        const uniqueArtNumbers = Array.from(new Set(rawArtNumbers.map((a) => String(a).trim())));

        if (uniqueArtNumbers.length > 0) {
          setRepeatArtworks(uniqueArtNumbers.map((num) => ({ artWorkNumber: num })));
          setArtWorkNumber(uniqueArtNumbers[0]);
          setAutoFetchMsg(`Auto-loaded Artwork No: ${uniqueArtNumbers[0]}`);
        } else {
          setRepeatArtworks([]);
          setArtWorkNumber("");
          setAutoFetchMsg("No previous Artwork Number found. You can enter it manually.");
        }

        // Gather ALL Job Card Numbers
        const rawJobCardNumbers = [
          ...jsList.map((j) => j.jobCardNo),
          ...sobList.map((s) => s.jobCardNo || s.jobCardNumber || s.referenceId),
          ...orderList.map((o) => o.jobCardNo || o.referenceId),
        ].filter((j) => j && String(j).trim() !== "");

        const uniqueJobCards = Array.from(new Set(rawJobCardNumbers.map((j) => String(j).trim())));

        if (uniqueJobCards.length > 0) {
          setRepeatJobCards(uniqueJobCards);
          setJobCardNo(uniqueJobCards[0]);
        } else {
          setRepeatJobCards([]);
          setJobCardNo("");
        }
      } catch (err) {
        console.error("Failed to fetch repeat product history:", err);
      }
    },
    [products]
  );

  const handleProceed = useCallback(() => {
    // Each problem is shown under its own field; focus goes to the first one (the date's is already shown under it)
    setSubmitted(true);
    if (dateError) return;
    if (!selectedProductId) {
      productRef.current?.focus();
      return;
    }
    if (gsmProblem) {
      gsmRef.current?.focus();
      return;
    }
    if (qtyProblem) {
      qtyRef.current?.focus();
      return;
    }

    const baseRateNum = getRateNum(rateBaseline);
    const currRateNum = getRateNum(rate);
    const hasBaselineRate = baseRateNum !== null && baseRateNum > 0;
    const hasCurrentRate = currRateNum !== null && currRateNum > 0;
    const isRateChanged = hasBaselineRate && hasCurrentRate && (baseRateNum !== currRateNum);
    if (isRateChanged && (!rateChangeInfo || rateChangeInfo.confirmedForValue !== currRateNum)) {
      setIsRateModalOpen(true);
      return;
    }

    const baseGsmNum = getGsmNum(gsmBaseline);
    const currGsmNum = getGsmNum(gsm);
    const hasBaselineGsm = baseGsmNum !== null && baseGsmNum > 0;
    const hasCurrentGsm = currGsmNum !== null && currGsmNum > 0;
    const isGsmChanged = hasBaselineGsm && hasCurrentGsm && (baseGsmNum !== currGsmNum);
    if (isGsmChanged && (!gsmChangeInfo || gsmChangeInfo.confirmedForValue !== currGsmNum)) {
      setIsGsmModalOpen(true);
      return;
    }

    onProceed({
      date,
      productId: selectedProductId,
      categoryId: selectedCategoryId,
      clientId: selectedClientId,
      paperTypeId: selectedPaperTypeId,
      paperTypeLabel: selectedPaperTypeLabel,
      gsm,
      gsmBaseline,
      gsmChangeReason: isGsmChanged && gsmChangeInfo?.reason ? gsmChangeInfo.reason : "",
      gsmEffectiveDate: isGsmChanged && gsmChangeInfo?.effectiveDate ? gsmChangeInfo.effectiveDate : "",
      artWorkNumber,
      totalQuantity,
      size,
      rate,
      rateBaseline,
      rateChangeReason: isRateChanged && rateChangeInfo?.reason ? rateChangeInfo.reason : "",
      rateEffectiveDate: isRateChanged && rateChangeInfo?.effectiveDate ? rateChangeInfo.effectiveDate : "",
      jobCardNo,
      jobType: "repeat",
    });
    onClose();
  }, [
    selectedProductId,
    date,
    dateError,
    gsmProblem,
    qtyProblem,
    selectedCategoryId,
    selectedClientId,
    selectedPaperTypeId,
    selectedPaperTypeLabel,
    gsm,
    gsmBaseline,
    gsmChangeInfo,
    artWorkNumber,
    totalQuantity,
    size,
    rate,
    rateBaseline,
    rateChangeInfo,
    jobCardNo,
    onProceed,
    onClose,
  ]);

  return (
    <>
      <Modal isOpen={isOpen} onClose={onClose} size="xl" isCentered scrollBehavior="outside">
      <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(4px)" />
      <ModalContent borderRadius="xl" boxShadow="2xl" overflow="visible" maxH="none">
        {/* Header */}
        <ModalHeader
          borderBottom="1px solid"
          borderColor="blue.700"
          py={3.5}
          px={5}
          pr="48px"
          bg="#275B9B"
          color="white"
          borderTopLeftRadius="xl"
          borderTopRightRadius="xl"
        >
          <HStack spacing={3} align="flex-start">
            <Flex
              align="center"
              justify="center"
              w="32px"
              h="32px"
              borderRadius="lg"
              bg="whiteAlpha.200"
              flexShrink={0}
              mt="1px"
            >
              <BiRevision size="18px" color="white" />
            </Flex>
            <VStack align="start" spacing={0.5} flex={1}>
              <Text fontSize="15px" fontWeight="700" letterSpacing="0.2px" color="white" lineHeight="1.2">
                Repeat Job Setup
              </Text>
              <Text fontSize="11px" fontWeight="400" color="blue.100" lineHeight="1.4">
                Select Product to auto-fetch Client, Category, Paper Type, GSM, Artwork Number, Qty, Rate & Size
              </Text>
            </VStack>
          </HStack>
        </ModalHeader>
        <ModalCloseButton color="white" top="12px" right="14px" _hover={{ bg: "whiteAlpha.200" }} />

        <ModalBody py={4} px={5} minH="320px" overflow="visible">
          {isLoadingMasterData ? (
            <VStack py={8} justify="center">
              <Spinner size="md" color="#275B9B" thickness="3px" />
              <Text fontSize="xs" fontWeight="bold" color="gray.600" mt={2}>
                Loading
              </Text>
            </VStack>
          ) : (
            <VStack spacing={3} align="stretch">
              {/* Row 1: Date & Select Product */}
              <SimpleGrid columns={2} spacing={3} w="100%">
                <FormControl isRequired isInvalid={Boolean(dateError)}>
                  <CustomFormLabel>Date</CustomFormLabel>
                  <InputGroup>
                    <InputMask
                      mask="99/99/9999"
                      value={date ? toDisplayDate(date) : ""}
                      onChange={(e) => {
                        const rawValue = e.target.value;
                        const stateVal = toStateDate(rawValue);
                        setDate(stateVal);
                      }}
                    >
                      {(inputProps) => (
                        <CustomInput
                          {...inputProps}
                          placeholder="DD/MM/YYYY"
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              dateInputRef.current?.showPicker();
                            }
                          }}
                        />
                      )}
                    </InputMask>

                    <InputRightElement h="1.5rem">
                      <Box
                        onClick={() => dateInputRef.current?.showPicker()}
                        cursor="pointer"
                        display="flex"
                        alignItems="center"
                        justifyContent="center"
                        h="100%"
                        px={2}
                        tabIndex={-1}
                        aria-hidden="true"
                      >
                        <CalendarIcon color="gray.600" focusable={false} w="12px" h="12px" />
                      </Box>
                      <input
                        type="date"
                        ref={dateInputRef}
                        max={todayStr}
                        min={sixDaysAgoStr}
                        tabIndex={-1}
                        aria-hidden="true"
                        style={{
                          position: "absolute",
                          top: 0,
                          left: 0,
                          opacity: 0,
                          width: "100%",
                          height: "100%",
                          cursor: "pointer",
                          pointerEvents: "none",
                          zIndex: -1,
                        }}
                        onChange={(e) => {
                          const selectedDate = e.target.value;
                          setDate(selectedDate);
                        }}
                      />
                    </InputRightElement>
                  </InputGroup>
                  {dateError && (
                    <FormErrorMessage fontSize="11px" mt={1}>{dateError}</FormErrorMessage>
                  )}
                </FormControl>

                <FormControl isRequired isInvalid={Boolean(productError)}>
                  <CustomFormLabel>Products</CustomFormLabel>
                  <InlineSearchSelect
                    ref={productRef}
                    placeholder="Select Product"
                    options={productOptions}
                    value={selectedProductId}
                    onChange={handleProductSelect}
                    isInvalid={Boolean(productError)}
                  />
                  {productError && <FormErrorMessage fontSize="11px" mt={1}>{productError}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>

              {/* Row 2: Category & Client Name */}
              <SimpleGrid columns={2} spacing={3} w="100%">
                <FormControl>
                  <CustomFormLabel>Category</CustomFormLabel>
                  <InlineSearchSelect
                    placeholder="Select Category"
                    options={categoryOptions}
                    value={selectedCategoryId}
                    onChange={setSelectedCategoryId}
                    isReadOnly={true}
                  />
                </FormControl>

                <FormControl>
                  <CustomFormLabel>Client Name</CustomFormLabel>
                  <InlineSearchSelect
                    placeholder="Select Client Name"
                    options={clientOptions}
                    value={selectedClientId}
                    onChange={setSelectedClientId}
                    isReadOnly={true}
                  />
                </FormControl>
              </SimpleGrid>

              {/* Row 3: Paper Type & GSM */}
              <SimpleGrid columns={2} spacing={3} w="100%">
                <FormControl>
                  <CustomFormLabel>Paper Type</CustomFormLabel>
                  <InlineSearchSelect
                    placeholder="Select Paper Type"
                    options={paperTypeOptions}
                    value={selectedPaperTypeId}
                    onChange={setSelectedPaperTypeId}
                    isReadOnly={true}
                  />
                </FormControl>

                <FormControl isInvalid={Boolean(gsmError)}>
                  <HStack justify="space-between" align="center" mb={1}>
                    <CustomFormLabel mb={0}>GSM</CustomFormLabel>
                    {selectedProductId && (
                      <Button
                        size="xs"
                        variant="ghost"
                        color="#275B9B"
                        _hover={{ bg: "#ECF4FF", color: "#1e477a" }}
                        h="18px"
                        px={1.5}
                        fontSize="10px"
                        fontWeight="600"
                        leftIcon={<BiHistory size={13} />}
                        onClick={() => handleOpenHistoryModal("gsm")}
                        cursor="pointer"
                      >
                        History
                      </Button>
                    )}
                  </HStack>
                  <CustomInput
                    ref={gsmRef}
                    placeholder="Enter GSM"
                    value={gsm}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, "").slice(0, 3);
                      setGsm(val);
                    }}
                    onBlur={handleGsmBlur}
                    isReadOnly={!selectedProductId}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {gsmError && <FormErrorMessage fontSize="11px" mt={1}>{gsmError}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>

              {/* Row 4: Artwork Number & Total Quantity */}
              <SimpleGrid columns={2} spacing={3} w="100%">
                <FormControl>
                  <CustomFormLabel>Artwork Number</CustomFormLabel>
                  {repeatArtworks.length > 1 ? (
                    <InlineSearchSelect
                      placeholder="Select ArtWork Number"
                      options={repeatArtworks.map((art) => ({
                        value: art.artWorkNumber,
                        label: art.artWorkNumber,
                      }))}
                      value={artWorkNumber}
                      onChange={setArtWorkNumber}
                      isReadOnly={true}
                    />
                  ) : (
                    <CustomInput
                      placeholder="Enter ArtWork Number"
                      value={artWorkNumber}
                      onChange={(e) => setArtWorkNumber(e.target.value)}
                      isReadOnly={true}
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                    />
                  )}
                </FormControl>

                <FormControl isInvalid={Boolean(qtyError)}>
                  <CustomFormLabel>Total Quantity</CustomFormLabel>
                  <CustomInput
                    ref={qtyRef}
                    placeholder="Enter Total Quantity"
                    value={totalQuantity}
                    onChange={(e) => {
                      const val = e.target.value.replace(/\D/g, "").slice(0, 8);
                      setTotalQuantity(val);
                    }}
                    onBlur={() => setQtyLeft(true)}
                    isReadOnly={!selectedProductId}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                  {qtyError && <FormErrorMessage fontSize="11px" mt={1}>{qtyError}</FormErrorMessage>}
                </FormControl>
              </SimpleGrid>

              {/* Row 5: Rate & Size */}
              <SimpleGrid columns={2} spacing={3} w="100%">
                <FormControl>
                  <HStack justify="space-between" align="center" mb={1}>
                    <CustomFormLabel mb={0}>Rate</CustomFormLabel>
                    {selectedProductId && (
                      <Button
                        size="xs"
                        variant="ghost"
                        color="#275B9B"
                        _hover={{ bg: "#ECF4FF", color: "#1e477a" }}
                        h="18px"
                        px={1.5}
                        fontSize="10px"
                        fontWeight="600"
                        leftIcon={<BiHistory size={13} />}
                        onClick={() => handleOpenHistoryModal("rate")}
                        cursor="pointer"
                      >
                        History
                      </Button>
                    )}
                  </HStack>
                  <CustomInput
                    placeholder="Enter Rate"
                    value={rate}
                    onChange={(e) => {
                      let val = e.target.value.replace(/[^0-9.]/g, "");
                      const parts = val.split(".");
                      let formatted = parts[0];
                      if (parts.length > 1) {
                        formatted += "." + parts.slice(1).join("").slice(0, 2);
                      }
                      setRate(formatted);
                    }}
                    onBlur={handleRateBlur}
                    isReadOnly={!selectedProductId}
                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                  />
                </FormControl>

                <FormControl>
                  <CustomFormLabel>
                    Size in mm {isThreeDimensional ? "(LxBxH)" : "(LxW)"}
                  </CustomFormLabel>
                  <HStack align="center" spacing={1} w="100%">
                    <CustomInput
                      placeholder="L"
                      value={dimensions.length}
                      onChange={(e) => handleDimensionChange("length", e.target.value)}
                      isReadOnly={true}
                      style={{ height: "1.5rem", fontSize: "0.75rem", textAlign: "center" }}
                    />
                    <Text fontSize="xs" fontWeight="bold" color="gray.500">x</Text>
                    <CustomInput
                      placeholder={isThreeDimensional ? "B" : "W"}
                      value={dimensions.width}
                      onChange={(e) => handleDimensionChange("width", e.target.value)}
                      isReadOnly={true}
                      style={{ height: "1.5rem", fontSize: "0.75rem", textAlign: "center" }}
                    />
                    {isThreeDimensional && (
                      <>
                        <Text fontSize="xs" fontWeight="bold" color="gray.500">x</Text>
                        <CustomInput
                          placeholder="H"
                          value={dimensions.height}
                          onChange={(e) => handleDimensionChange("height", e.target.value)}
                          isReadOnly={true}
                          style={{ height: "1.5rem", fontSize: "0.75rem", textAlign: "center" }}
                        />
                      </>
                    )}
                  </HStack>
                </FormControl>
              </SimpleGrid>
            </VStack>
          )}
        </ModalBody>

        <ModalFooter borderTop="1px solid" borderColor="gray.200" py={2.5} bg="gray.50">
          <HStack spacing={3}>
            <Button size="xs" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <CustomButton
              designType={1}
              size="xs"
              color="white"
              background="#275B9B"
              border="1px solid #ECF4FF"
              borderRadius="md"
              leftIcon={<BiCheckCircle />}
              isDisabled={isLoadingMasterData}
              onClick={handleProceed}
            >
              Proceed to Create Order
            </CustomButton>
          </HStack>
        </ModalFooter>
      </ModalContent>
    </Modal>

    {/* Rate Change Reason Modal */}
    <RateGsmChangeReasonModal
      isOpen={isRateModalOpen}
      onClose={handleCancelRateModal}
      onConfirm={handleConfirmRateModal}
      type="rate"
      lockEffectiveDateToToday={true}
    />

    {/* GSM Change Reason Modal */}
    <RateGsmChangeReasonModal
      isOpen={isGsmModalOpen}
      onClose={handleCancelGsmModal}
      onConfirm={handleConfirmGsmModal}
      type="gsm"
      lockEffectiveDateToToday={true}
    />

    {/* Product Rate & GSM History Modal */}
    {isHistoryModalOpen && (
      <ProductRateGsmHistoryModal
        isOpen={isHistoryModalOpen}
        onClose={() => setIsHistoryModalOpen(false)}
        productId={selectedProductId}
        productCode={selectedProduct?.productCode || ""}
        productName={selectedProduct?.productName || ""}
        historyType={historyType}
      />
    )}
  </>
  );
}
