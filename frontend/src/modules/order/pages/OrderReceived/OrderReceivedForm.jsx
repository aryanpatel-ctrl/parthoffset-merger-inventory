import apiClient from "../../../../api/client";
import { useQuery } from "@tanstack/react-query";
//OrderReceivedForm.jsx//
import * as React from "react";
import { useEffect, useState, useRef, forwardRef, useMemo, useCallback } from "react";
import { useFormState } from "../../../../hooks/useFormState.jsx";
import { useFormData } from "../../../../hooks/useFormData";
import { useMultipleDropdowns } from "../../../../hooks/useDropdownData";
import { useRemoteSearch } from "../../../../hooks/useRemoteSearch";
import { dataOf } from "../../../../api/rows";
import { useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import { CreatedInfoFields } from "../../../../shared/components/forms";
import FormLayout from "../../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../../Admin/layouts/SectionLayout";
import {
  FormControl,
  FormErrorMessage,
  Input,
  SimpleGrid,
  Table,
  Tbody,
  Td,
  Text,
  Th,
  Thead,
  Tr,
  Box,
  Spinner,
  Radio,
  RadioGroup,
  Stack,
  IconButton,
  Button,
  Checkbox,
  Divider,
  HStack,
  Heading,
  InputGroup,
  InputRightElement,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalCloseButton,
  ModalBody,
  ModalFooter,
  Flex,
  Menu,
  MenuButton,
  MenuList,
  MenuItem,
  VStack,
  Grid,
  GridItem,
  Tooltip,
} from "@chakra-ui/react";
import { AddIcon, CalendarIcon, ChevronDownIcon, DeleteIcon, EditIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../../shared/components/forms/CustomSelect";
import CustomMultiSelect from "../../../../shared/components/forms/CustomMultiSelect";
import { orderReceivedService, orderModeService } from "../../../../api/services";
import CustomModal from "../../../../shared/components/modals/CustomModel";
import QuickProductModal from "./components/QuickProductModal";
import ClientFormModal from "../../../master/pages/Client/ClientFormModal";
import ButtonsLayout from "../../../../Admin/layouts/ButtonsLayout";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { useFormSubmit } from "../../../../hooks/useFormSubmit";
import CustomMonthYearMask from "../../../../shared/components/forms/CustomMonthYearMask";
import { ConsigneeModal, BatchModal } from "../../components";
import { BiSolidPencil } from "react-icons/bi";
import CustomIconButton from "../../../../shared/components/forms/CustomIconButton";
import _ from "../../../../utils/lodashLite";
import { useTheme } from "../../../../Admin/context/ThemeContext";
import { useUser } from "../../../../Admin/context/UserContext";
import { toDisplayDate, toStateDate, getToday, dayInIndia, dayPlus } from "../../../../utils/dateUtils";
import { formatDate } from "../../../../shared/doc/format.js";

/** An order is due its date plus its ETC days: worked out, on the server too, never kept */
const deliveryDayOf = (date, etc) => dayPlus(date, etc);
import { cleanNum } from "../../../../utils/numberUtils";
import { focusNeighbour } from "../../../../utils/focusMove";
import DropdownEmpty from "../../../../shared/components/forms/DropdownEmpty";
import { useConfirm } from "../../../../shared/doc/useConfirm";
import { ReasonDialog } from "../../../../shared/doc";
import { ChangeHistory, FlowPath, useDocTrail } from "../../components/DocTrail";

/**
 * The refusals of Complete that a reason answers (the server's codes): what to ask, and the field it goes back in. Asked
 * here since the order's own page was removed (owner 2026-12-25: this form is the order's page)
 */
const COMPLETE_ASKS = {
  CREDIT_LIMIT: { title: "Release it over the credit limit?", placeholder: "Why is it released (payment received, agreed by…)?", field: "creditReleaseReason" },
  DUE_TOO_SOON: { title: "Take it sooner than the lead time?", placeholder: "Why (the client agreed, it is rushed…)?", field: "soonReason" },
};

const normalizeCompleteStatus = (value) => {
  const status = String(value || "").trim().toLowerCase();
  return status === "completed" ? "complete" : status;
};

const isCompleteStatus = (value) => {
  const status = String(value || "").trim().toLowerCase();
  return status === "complete" || status === "completed";
};

const InlineSearchSelect = React.memo(forwardRef((props, ref) => {
  const {
    options,
    value,
    onChange,
    placeholder,
    isReadOnly,
    onAddNew,
    addNewLabel,
    isInvalid,
    populatedLabel,
    isLoading = false,
    // Server search as typed (useRemoteSearch's search): resolves with the matching ids; the parent adds the rows found
    // to `options`, and a row matched on a field not in its label (a code) still shows
    onSearch,
    // Opened: the first rows by name read from the server (useRemoteSearch's browse), so the list shows at once as TEAM's
    onOpen,
  } = props;
  const [searchTerm, setSearchTerm] = useState("");
  const [remoteHits, setRemoteHits] = useState(null);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const term = searchTerm.trim();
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
  }, [searchTerm]);
  const [isOpen, setIsOpen] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const openList = () => {
    setIsOpen(true);
    if (!onOpen) return;
    setBrowsing(true);
    Promise.resolve(onOpen()).catch(() => {}).finally(() => setBrowsing(false));
  };
  const [visibleCount, setVisibleCount] = useState(100);
  const { getStyles } = useTheme();
  // Focused, or open: the border and ring of the focused text boxes, from the same setting (styles/style.js, select.focusBorderColor).
  // A field marked invalid stays red
  const focusColor = getStyles("select").focusBorderColor;
  const focusStyle = isInvalid ? undefined : { borderColor: focusColor, boxShadow: `0 0 0 1px ${focusColor}`, outline: "none" };
  const initialFocusRef = useRef(null);
  const menuButtonRef = useRef(null);
  // The button is also given to the parent's ref (the form focuses it after a popup closes)
  const setButtonRef = useCallback((node) => {
    menuButtonRef.current = node;
    if (typeof ref === "function") ref(node);
    else if (ref) ref.current = node;
  }, [ref]);

  useEffect(() => {
    setVisibleCount(100);
  }, [searchTerm, isOpen]);

  const handleListScroll = useCallback((e) => {
    const { scrollTop, scrollHeight, clientHeight } = e.currentTarget;
    if (scrollTop + clientHeight >= scrollHeight - 30) {
      setVisibleCount((prev) => prev + 100);
    }
  }, []);

  const filteredOptions = useMemo(() => {
    if (!searchTerm || !searchTerm.trim()) return options || [];
    const searchWords = searchTerm.toLowerCase().replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const hits = remoteHits && remoteHits.term === searchTerm.trim() ? remoteHits.ids : null;
    return (options || []).filter((opt) => {
      const labelNorm = String(opt?.label || "").toLowerCase().replace(/\s+/g, " ");
      return searchWords.every((word) => labelNorm.includes(word)) || (hits ? hits.has(String(opt.value)) : false);
    });
  }, [options, searchTerm, remoteHits]);

  // Selected item always appears at top; remaining items follow in filtered order
  const displayedOptions = useMemo(() => {
    const selectedOpt = value ? filteredOptions.find((opt) => opt.value === value) : null;
    const rest = value ? filteredOptions.filter((opt) => opt.value !== value) : filteredOptions;
    const sliced = rest.slice(0, visibleCount);
    return selectedOpt ? [selectedOpt, ...sliced] : sliced;
  }, [filteredOptions, value, visibleCount]);

  const selectedOption = options?.find((opt) => opt.value === value);
  const displayLabel = selectedOption ? selectedOption.label : (populatedLabel || placeholder);

  return (
    <Menu
      isOpen={isOpen}
      onClose={() => {
        setIsOpen(false);
        setSearchTerm("");
      }}
      isLazy
      initialFocusRef={initialFocusRef}
      matchWidth
    >
      <MenuButton
        ref={setButtonRef}
        as={Button}
        onClick={() => {
          if (isReadOnly) return;
          if (isOpen) setIsOpen(false);
          else openList();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            if (!isReadOnly && !isOpen) openList();
          }
        }}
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
        bg={isReadOnly ? "gray.100" : "transparent"}
        color={isReadOnly ? "gray.500" : (selectedOption || populatedLabel ? "black" : "#485153ff")}
        opacity={isReadOnly ? 0.7 : 1}
        cursor={isReadOnly ? "not-allowed" : "pointer"}
        _disabled={{ opacity: 0.7, cursor: "not-allowed", bg: "gray.100", color: "gray.500" }}
        // The full name on hover (a long product or client name is cut in the box), as TEAM's
        title={selectedOption || populatedLabel ? displayLabel || "" : ""}
        position="relative"
      >
        <Flex align="center" width="100%" pr={6}>
          <Text isTruncated>{displayLabel}</Text>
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
        minW="100%" p={2} zIndex={100} maxH="300px"
        onKeyDown={(e) => {
          // Tab in the open list (the search box or an option): Chakra's menu blocks it, so the list closes and focus
          // moves to the next field (Shift+Tab: the previous one) as Tab would. Focus goes first: Chakra then leaves it
          if (e.key === "Tab") {
            e.preventDefault();
            focusNeighbour(menuButtonRef.current, e.shiftKey);
            setIsOpen(false);
            setSearchTerm("");
          }
        }}
      >
        <Input
          ref={initialFocusRef}
          placeholder="Search..."
          size="xs"
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              e.stopPropagation();
              const items = e.currentTarget
                .closest("[role='menu']")
                ?.querySelectorAll("[role='menuitem']");
              if (items && items.length > 0) {
                const idx = e.key === "ArrowDown" ? 0 : items.length - 1;
                items[idx]?.focus();
              }
            }
            if (e.key === "Enter") {
              e.preventDefault();
              if (filteredOptions.length > 0) {
                onChange(filteredOptions[0].value);
                setIsOpen(false);
              }
            }
          }}
          mb={2}
        />
        <VStack align="start" maxH="200px" overflowY="auto" spacing={0} width="100%" onScroll={handleListScroll}>
          {onAddNew && !isReadOnly && (
            <MenuItem
              onClick={(e) => {
                e.stopPropagation();
                onAddNew();
                setIsOpen(false);
              }}
              onKeyDownCapture={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  e.stopPropagation();
                  onAddNew();
                  setIsOpen(false);
                }
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  e.stopPropagation();
                  initialFocusRef.current?.focus();
                }
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  e.stopPropagation();
                  const firstItem = e.currentTarget.nextElementSibling;
                  if (firstItem) firstItem.focus();
                }
              }}
              fontSize="0.75rem"
              color="blue.500"
              fontWeight="bold"
              _hover={{ bg: "#275B9B", color: "white" }}
              _focus={{ bg: "#275B9B", color: "white" }}
            >
              ➕ {addNewLabel}
            </MenuItem>
          )}
          {isLoading || searching || (browsing && !displayedOptions.length) ? (
            <Flex align="center" justify="center" py={5} px={3} direction="column" gap={2} w="100%">
              <Spinner size="sm" color="#275B9B" thickness="2.5px" speed="0.65s" />
              <Text fontSize="0.75rem" color="gray.500" fontWeight="medium">Loading...</Text>
            </Flex>
          ) : displayedOptions.length > 0 ? (
            <>
              {displayedOptions.map((opt, idx) => {
                const isSelected = value === opt.value;
                // Show a thin divider line after the selected (pinned) item
                const showDivider = idx === 1 && displayedOptions[0].value === value && !searchTerm;
                return (
                  <React.Fragment key={opt.value}>
                    {showDivider && (
                      <Box w="100%" px={1} py="1px">
                        <Box borderBottom="1px solid" borderColor="gray.200" />
                      </Box>
                    )}
                    <MenuItem
                      title={opt.label}
                      onClick={() => {
                        onChange(opt.value);
                        setIsOpen(false);
                      }}
                      onKeyDownCapture={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          onChange(opt.value);
                          setIsOpen(false);
                        }
                        if (e.key === "ArrowUp") {
                          const isFirst = onAddNew && !isReadOnly ? false : idx === 0;
                          if (isFirst) {
                            e.preventDefault();
                            e.stopPropagation();
                            initialFocusRef.current?.focus();
                          }
                        }
                      }}
                      fontSize="0.75rem"
                      bg={isSelected ? "#EBF4FF" : "transparent"}
                      color={isSelected ? "#275B9B" : "inherit"}
                      fontWeight={isSelected ? "bold" : "normal"}
                      _hover={{ bg: "#275B9B !important", color: "white !important" }}
                      _focus={{ bg: "#275B9B !important", color: "white !important" }}
                      _active={{ bg: "#275B9B !important", color: "white !important" }}
                    >
                      <Flex align="center" justify="space-between" w="100%">
                        <Text isTruncated flex={1}>{opt.label}</Text>
                        {isSelected && (
                          <Box
                            ml={2}
                            flexShrink={0}
                            display="inline-flex"
                            alignItems="center"
                            justifyContent="center"
                            bg="#275B9B"
                            color="white"
                            borderRadius="full"
                            w="14px"
                            h="14px"
                          >
                            <svg viewBox="0 0 24 24" width="8px" height="8px" stroke="currentColor" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points="20 6 9 17 4 12" />
                            </svg>
                          </Box>
                        )}
                      </Flex>
                    </MenuItem>
                  </React.Fragment>
                );
              })}
              {filteredOptions.length > displayedOptions.length && (
                <Box p={1.5} textAlign="center" w="100%" bg="gray.50" borderTop="1px solid" borderColor="gray.100">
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
          ) : onSearch && searchTerm.trim().length < 2 ? (
            <DropdownEmpty>Type 2 or more letters to search</DropdownEmpty>
          ) : (
            <DropdownEmpty />
          )}
        </VStack>
      </MenuList>
    </Menu>
  );
}));

export default function OrderReceivedForm({ id: propId, isReadOnly: isReadOnlyProp = false, onClose }) {
  const {
    id,
    navigate,
    loading, setLoading,
    errors, setErrors,
    showSuccess, showError,
  } = useFormState({ propId, isReadOnly: isReadOnlyProp });
  const today = getToday();
  // The order form's limits are the company's settings (owner 2026-11-22: were typed here): how many days back an order
  // may be dated, how many months back its PO, a new order's days to deliver; until they arrive the server checks alone
  const { data: orderFormSettings } = useQuery({
    queryKey: ["order-form-settings"],
    queryFn: async ({ signal }) => (await apiClient.get("/inventory/settings/order-form", { signal }))?.data ?? null,
    staleTime: 10 * 60 * 1000,
    meta: { silent: true },
  });
  const maxDaysBack = orderFormSettings?.maxDaysBack ?? null;
  const poMonthsBack = orderFormSettings?.poMonthsBack ?? null;
  const defaultDaysToDeliver = orderFormSettings?.defaultDaysToDeliver ?? null;
  // The most days to deliver (the server's limit, sent with the settings)
  const maxEtc = orderFormSettings?.maxDaysToDeliver ?? 365;
  // The batch validity months offered and how far back a batch may be made (owner 2026-11-22: were a typed 12–36 and 3)
  const validityChoices = (orderFormSettings?.batchValidityMonths ?? []).map(String);
  const mfgMonthsBack = orderFormSettings?.batchMfgMonthsBack ?? null;
  const threeMonthsAgoDate = new Date();
  if (poMonthsBack !== null) threeMonthsAgoDate.setMonth(threeMonthsAgoDate.getMonth() - poMonthsBack);
  const threeMonthsAgoStr = poMonthsBack !== null ? dayInIndia(threeMonthsAgoDate) : undefined;
  const sixDaysAgoDate = new Date();
  if (maxDaysBack !== null) sixDaysAgoDate.setDate(sixDaysAgoDate.getDate() - maxDaysBack);
  const sixDaysAgoStr = maxDaysBack !== null ? `${sixDaysAgoDate.getFullYear()}-${String(sixDaysAgoDate.getMonth() + 1).padStart(2, "0")}-${String(sixDaysAgoDate.getDate()).padStart(2, "0")}` : undefined;
  const { isSuperAdmin, permission } = useUser();
  // Its days to deliver (ETC) change with their own right (owner 2026-11-22: was the Super Admin's only)
  const mayEditEtc = !!isSuperAdmin || (permission || []).includes("orderreceivedreport_etc");

  // True when any related Job Sheet has been converted to a Job Card.
  // While true, the order is permanently locked from editing.
  const [hasConvertedJobCard, setHasConvertedJobCard] = useState(false);
  const normalizeId = (field) => (field && typeof field === "object" && field._id ? field._id : field);

  // Fetch dropdowns using centralized hook (useCache: false ensures fresh master records on create/edit). The products
  // and clients are searched on the server as typed (useRemoteSearch below), never the whole list
  const { data: dropdowns, loading: dropdownsLoading } = useMultipleDropdowns({
    rawOrderModes: { endpoint: "/order-mode", params: { status: id ? "all" : undefined, limit: 500 } },
    rawCategories: { endpoint: "/category/all", params: { limit: 500 } },
    rawPaperTypes: { endpoint: "/paper-type", params: { limit: 1000 } },
  }, { useCache: false});
  const {
    rawOrderModes = [],
    rawCategories = [],
    rawPaperTypes = [],
  } = dropdowns;

  // Track locally added items
  const [addedOrderModes, setAddedOrderModes] = useState([]);
  const [isCategoryDisabled, setIsCategoryDisabled] = useState(false);
  const [isClientDisabled, setIsClientDisabled] = useState(false);
  const [isGsmDisabled, setIsGsmDisabled] = useState(false);

  // The products and clients: the first rows by name once the dropdown is opened (as TEAM's, a list at once), what a
  // search found, the order's own and one just added (the server searches them as typed: thousands of each, never
  // loaded whole). The clients as the form read them before (every status)
  const { found: foundProducts, search: searchProducts, remember: rememberProducts, browse: browseProducts } = useRemoteSearch("/product");
  const clientParams = useMemo(() => ({ status: "all" }), []);
  const { found: foundClients, search: searchClients, remember: rememberClients, browse: browseClients } = useRemoteSearch("/client", clientParams);
  const byName = (field) => (a, b) => (a?.[field] || "").toLowerCase().localeCompare((b?.[field] || "").toLowerCase());
  const products = useMemo(() => [...foundProducts].sort(byName("productName")), [foundProducts]);
  const clients = useMemo(() => [...foundClients].sort(byName("clientName")), [foundClients]);

  // Process categories (dedupe and sort) - fully dynamic from API
  const categories = useMemo(() => {
    const uniqueCategories = [];
    const seenNames = new Set();
    rawCategories.forEach((cat) => {
      const nameRaw = (cat.name || "").replace(/\s+/g, " ").trim();
      const nameLower = nameRaw.toLowerCase();
      if (!seenNames.has(nameLower)) {
        seenNames.add(nameLower);
        uniqueCategories.push({ ...cat, name: nameRaw });
      }
    });
    return uniqueCategories.sort((a, b) =>
      (a?.name || "").toLowerCase().localeCompare((b?.name || "").toLowerCase())
    );
  }, [rawCategories]);

  const productOptions = useMemo(() => (
    products?.map((o) => ({
      label: o.productCode ? `${o.productCode} - ${o.productName || "Unnamed"}` : (o.productName || "Unnamed"),
      value: normalizeId(o._id),
    })) || []
  ), [products]);

  const clientOptions = useMemo(() => (
    clients?.map((o) => ({ label: o.clientName, value: o._id })) || []
  ), [clients]);

  // Process order modes
  const orderModes = useMemo(() => {
    const allModes = [...rawOrderModes, ...addedOrderModes];
    return allModes.sort((a, b) =>
      (a?.name || "").toLowerCase().localeCompare((b?.name || "").toLowerCase())
    );
  }, [rawOrderModes, addedOrderModes]);

  // Process paper types (dedupe and sort) - fully dynamic from API
  const allPaperTypes = useMemo(() => {
    const uniquePapers = [];
    const seenNames = new Set();
    rawPaperTypes.forEach((paper) => {
      const nameRaw = (paper.name || "").replace(/\s+/g, " ").trim();
      const nameLower = nameRaw.toLowerCase();
      if (!seenNames.has(nameLower)) {
        seenNames.add(nameLower);
        uniquePapers.push({ ...paper, name: nameRaw });
      }
    });
    return uniquePapers.sort((a, b) =>
      (a?.name || "").toLowerCase().localeCompare((b?.name || "").toLowerCase())
    );
  }, [rawPaperTypes]);

  const [orderReceived, setOrderReceived] = useState({
    status: "1",
    date: today,
    noOfBatches: 0,
    batches: [],
    product: "",
    productLabel: "",
    products: [],
    productsLabels: [],
    client: "",
    clientLabel: "",
    poNo: "",
    poDate: "",
    orderMode: "",
    orderModeLabel: "",
    category: "",
    categoryLabel: "",
    totalQuantity: "",
    paperType: "",
    paperTypeLabel: "",
    gsm: "",
    deliveryAt: "",
    deliveryAtAddress: "",
    consigneeName: "",
    consigneeAddress: "",
    consigneeGst: "",
    extraNotes: "",
    comment: "",
    orderReceivedStatus: "pending",
    isBatchRequired: "false",
    artWorkNumber: "",
    etc: "",
  });

  const [initialOrderReceived, setInitialOrderReceived] = useState(null);
  // Complete's questions (credit limit, lead time) and the reasons given so far
  const [asking, setAsking] = useState(null);
  const completeReasons = useRef({});
  const refusalCode = useRef(null);
  const [rateBaseline, setRateBaseline] = useState(null);
  const [gsmBaseline, setGsmBaseline] = useState(null);
  // A rate or GSM other than the product's is the order's own, from its date: no effective date of its own (it was never kept)
  const [rateChangeReason, setRateChangeReason] = useState("");
  const [gsmChangeReason, setGsmChangeReason] = useState("");

  const [searchParams] = useSearchParams();
  const searchJobType = searchParams.get("jobType");
  const searchProductId = searchParams.get("productId");
  const searchCategoryId = searchParams.get("categoryId");
  const searchClientId = searchParams.get("clientId");
  const searchPaperTypeId = searchParams.get("paperTypeId");
  const searchPaperTypeLabel = searchParams.get("paperTypeLabel");
  const searchGsm = searchParams.get("gsm");
  const searchGsmBaseline = searchParams.get("gsmBaseline");
  const searchGsmChangeReason = searchParams.get("gsmChangeReason");
  const searchArtWorkNumber = searchParams.get("artWorkNumber");
  const searchDate = searchParams.get("date");
  const searchTotalQuantity = searchParams.get("totalQuantity");
  const searchSize = searchParams.get("size");
  const searchRate = searchParams.get("rate");
  const searchRateBaseline = searchParams.get("rateBaseline");
  const searchRateChangeReason = searchParams.get("rateChangeReason");

  useEffect(() => {
    if (id) return; // Only when creating a new Order Received document

    if (searchJobType === "repeat") {
      const initialRateBaseline = searchRateBaseline !== null && searchRateBaseline !== undefined && searchRateBaseline !== ""
        ? searchRateBaseline
        : searchRate;
      if (initialRateBaseline !== null && initialRateBaseline !== undefined && initialRateBaseline !== "") {
        setRateBaseline(String(initialRateBaseline));
      }

      const initialGsmBaseline = searchGsmBaseline !== null && searchGsmBaseline !== undefined && searchGsmBaseline !== ""
        ? searchGsmBaseline
        : searchGsm;
      if (initialGsmBaseline !== null && initialGsmBaseline !== undefined && initialGsmBaseline !== "") {
        setGsmBaseline(String(initialGsmBaseline));
      }

      if (searchRateChangeReason) setRateChangeReason(searchRateChangeReason);
      if (searchGsmChangeReason) setGsmChangeReason(searchGsmChangeReason);

      setOrderReceived((prev) => ({
        ...prev,
        artWork: "repeat",
        ...(searchDate ? { date: searchDate } : {}),
        ...(searchProductId ? { product: searchProductId, products: [searchProductId] } : {}),
        ...(searchCategoryId ? { category: searchCategoryId } : {}),
        ...(searchClientId ? { client: searchClientId } : {}),
        ...(searchPaperTypeId ? { paperType: searchPaperTypeId } : {}),
        ...(searchPaperTypeLabel ? { paperTypeLabel: searchPaperTypeLabel } : {}),
        ...(searchGsm ? { gsm: searchGsm } : {}),
        ...(searchArtWorkNumber ? { artWorkNumber: searchArtWorkNumber } : {}),
        ...(searchTotalQuantity ? { totalQuantity: searchTotalQuantity } : {}),
        ...(searchSize ? { sizeInMm: searchSize, size: searchSize } : {}),
        ...(searchRate ? { rate: searchRate } : {}),
      }));
    }
  }, [id, searchJobType, searchProductId, searchCategoryId, searchClientId, searchPaperTypeId, searchPaperTypeLabel, searchGsm, searchGsmBaseline, searchGsmChangeReason, searchArtWorkNumber, searchDate, searchTotalQuantity, searchSize, searchRate, searchRateBaseline, searchRateChangeReason]);

  // The chosen product and client as whole records (an order opened, a repeat job, a product's client): read by id once
  // when no search brought them (the delivery addresses and the product's client and GSM are read from them)
  const knownProduct = products.some((p) => String(p._id) === String(normalizeId(orderReceived.product)));
  const knownClient = clients.some((c) => String(c._id) === String(normalizeId(orderReceived.client)));
  useEffect(() => {
    const productId = normalizeId(orderReceived.product);
    if (!productId || knownProduct) return;
    apiClient.get(`/product/${productId}`).then((res) => rememberProducts(dataOf(res, {}))).catch(() => {});
  }, [orderReceived.product, knownProduct]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const clientId = normalizeId(orderReceived.client);
    if (!clientId || knownClient) return;
    apiClient.get(`/client/${clientId}`).then((res) => rememberClients(dataOf(res, {}))).catch(() => {});
  }, [orderReceived.client, knownClient]); // eslint-disable-line react-hooks/exhaustive-deps

  // Sync disabled states for Client Name and GSM based on Product selection and Edit mode
  useEffect(() => {
    if (!orderReceived.product) {
      setIsClientDisabled(false);
      setIsGsmDisabled(false);
      return;
    }

    const prodId = typeof orderReceived.product === "object" ? orderReceived.product._id : orderReceived.product;
    const match = products.find(
      (p) => String(normalizeId(p._id)) === String(normalizeId(prodId))
    );
    const prodObj = typeof orderReceived.product === "object" ? orderReceived.product : match;

    if (prodObj) {
      const productClient = prodObj.client ? normalizeId(prodObj.client) : "";
      const productGsm = prodObj.gsm !== undefined && prodObj.gsm !== null && prodObj.gsm !== "" ? prodObj.gsm : "";

      setIsClientDisabled(Boolean(productClient || (id && orderReceived.client)));
      setIsGsmDisabled(Boolean(productGsm || (id && orderReceived.gsm)));
    } else if (id) {
      if (orderReceived.client) setIsClientDisabled(true);
      if (orderReceived.gsm) setIsGsmDisabled(true);
    }
  }, [orderReceived.product, orderReceived.client, orderReceived.gsm, products, id]);

  // Mode flags for conditional editing after order completion:
  //   - isFormFullyReadOnly: view modal OR a Job Card has been converted (lock everything).
  //   - isLimitedEdit:       order is "complete" and no Job Card converted; only Total
  //                          Quantity, Is Batch Required, batches and order status are editable.
  //   - isReadOnly:          default for fields that must lock under either mode.
  //   - isQuantityFieldReadOnly: used by the few fields permitted in limited-edit mode.
  // Dispatched (closed) or cancelled: only read (owner 2026-12-25: this form is the order's page, opened from the list)
  const isFinishedOrder = Boolean(id) && (["closed", "done", "cancelled"].includes(String(initialOrderReceived?.orderReceivedStatus || "").toLowerCase()) || Number(initialOrderReceived?.status) === 3);
  const isFormFullyReadOnly =
    isReadOnlyProp || (Boolean(id) && hasConvertedJobCard) || isFinishedOrder;
  const isLimitedEdit =
    !isReadOnlyProp &&
    Boolean(id) &&
    !hasConvertedJobCard &&
    isCompleteStatus(initialOrderReceived?.orderReceivedStatus);
  const isReadOnly = isFormFullyReadOnly || isLimitedEdit;
  const isQuantityFieldReadOnly = isFormFullyReadOnly;
  const isRepeatJobMode =
    searchJobType === "repeat" ||
    orderReceived.artWork === "repeat" ||
    orderReceived.jobType === "repeat";

  // A Job Card made for the order (open or completed; a cancelled one not) locks the form for good, as TEAM's and as the
  // server refuses its edits then: the order says so itself (jobCardGenerated, read with it below)

  // Get selected category object
  const selectedCategory = useMemo(() => {
    return categories.find((cat) => cat._id === orderReceived.category);
  }, [categories, orderReceived.category]);

  // Auto-sync paperType (ID & label) when paperType or allPaperTypes is loaded
  useEffect(() => {
    if (orderReceived.paperType && allPaperTypes.length > 0) {
      const strVal = String(orderReceived.paperType).trim();
      const lowerVal = strVal.toLowerCase();
      const foundPt = allPaperTypes.find(
        (pt) =>
          String(pt._id) === strVal ||
          String(pt.id) === strVal ||
          (pt.name || "").trim().toLowerCase() === lowerVal ||
          (pt.paperTypeName || "").trim().toLowerCase() === lowerVal
      );
      if (foundPt) {
        if (orderReceived.paperType !== String(foundPt._id) || orderReceived.paperTypeLabel !== foundPt.name) {
          setOrderReceived((prev) => ({
            ...prev,
            paperType: String(foundPt._id),
            paperTypeLabel: foundPt.name,
          }));
        }
      } else if (!orderReceived.paperTypeLabel) {
        setOrderReceived((prev) => ({
          ...prev,
          paperTypeLabel: strVal,
        }));
      }
    }
  }, [allPaperTypes, orderReceived.paperType, orderReceived.paperTypeLabel]);

  // Filter paper types based on selected category's allowedPaperTypes
  const paperTypes = useMemo(() => {
    if (!selectedCategory?.allowedPaperTypes || selectedCategory.allowedPaperTypes.length === 0) {
      return allPaperTypes; // Show all if no category selected or no restrictions
    }
    const allowedIds = selectedCategory.allowedPaperTypes.map((id) =>
      typeof id === "object" ? String(id._id || id.id || id) : String(id)
    );
    let filtered = allPaperTypes.filter((pt) => allowedIds.includes(String(pt._id)));
    if (orderReceived.paperType) {
      const strVal = String(orderReceived.paperType).trim();
      const lowerVal = strVal.toLowerCase();
      const currentPt = allPaperTypes.find(
        (pt) =>
          String(pt._id) === strVal ||
          String(pt.id) === strVal ||
          (pt.name || "").trim().toLowerCase() === lowerVal ||
          (pt.paperTypeName || "").trim().toLowerCase() === lowerVal
      );
      if (currentPt && !filtered.some((pt) => String(pt._id) === String(currentPt._id))) {
        filtered = [...filtered, currentPt];
      }
    }
    return filtered;
  }, [allPaperTypes, selectedCategory, orderReceived.paperType]);

  const [isProductOpen, setIsProductOpen] = useState(false);
  const [isClientOpen, setIsClientOpen] = useState(false);
  const [isOrderModeOpen, setIsOrderModeOpen] = useState(false);
  const [isConsigneeModalOpen, setIsConsigneeModalOpen] = useState(false);
  const [isBatchModalOpen, setIsBatchModalOpen] = useState(false);
  const [isBatchModeModalOpen, setIsBatchModeModalOpen] = useState(false);
  const [tempBatchMode, setTempBatchMode] = useState("auto");
  const [isBatchDisableConfirmOpen, setIsBatchDisableConfirmOpen] = useState(false);
  const [isFactoryModalOpen, setIsFactoryModalOpen] = useState(false);
  const [selectedFactoryOption, setSelectedFactoryOption] = useState("main");
  const [selectedFactoryName, setSelectedFactoryName] = useState("");
  const dateInputRef = useRef(null);
  const poDateInputRef = useRef(null);
  const productsRef = useRef(null);
  const clientsRef = useRef(null);
  const deliveryAtRef = useRef(null);
  const batchYesRadioRef = useRef(null);
  const batchNoRadioRef = useRef(null);
  const prevDeliveryAtRef = useRef("");
  const prevDeliveryAtAddressRef = useRef("");


  // Proactively restore keyboard focus to the Delivery At dropdown when modals close
  useEffect(() => {
    if (!isFactoryModalOpen && orderReceived.deliveryAt === "factory") {
      const timer = setTimeout(() => {
        deliveryAtRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isFactoryModalOpen, orderReceived.deliveryAt]);

  useEffect(() => {
    if (!isConsigneeModalOpen && orderReceived.deliveryAt === "consignee") {
      const timer = setTimeout(() => {
        deliveryAtRef.current?.focus();
      }, 50);
      return () => clearTimeout(timer);
    }
  }, [isConsigneeModalOpen, orderReceived.deliveryAt]);

  // Centralized data fetching using useFormData hook
  useFormData({
    id,
    fetchFn: (docId) => {
      const cleanId = docId?.trim();
      return orderReceivedService.getById(cleanId);
    },
    setFormData: (data) => {
      const fetchedData = {
        ...data,
        orderReceivedStatus: normalizeCompleteStatus(data.orderReceivedStatus) || "pending",
        // Days, as the checks compare them (YYYY-MM-DD): the server sends 2026-12-25T00:00:00.000Z, which as text is
        // "after" today's 2026-12-25, so a PO dated today was refused as in the future on Update (2026-12-25)
        date: typeof data.date === "string" ? data.date.slice(0, 10) : data.date,
        poDate: typeof data.poDate === "string" ? data.poDate.slice(0, 10) : data.poDate,
        totalQuantity: data.totalQuantity ?? "",
        artWorkNumber: data.artWorkNumber || "",
        product: normalizeId(data.product),
        productLabel: data.product?.productName || "",
        products: Array.isArray(data.products) && data.products.length > 0 ? data.products.map(normalizeId) : (data.product ? [normalizeId(data.product)] : []),
        productsLabels: Array.isArray(data.products) && data.products.length > 0 ? data.products.map(p => p.productName || "") : (data.product?.productName ? [data.product.productName] : []),
        client: normalizeId(data.client),
        clientLabel: data.client?.clientName || "",
        orderMode: normalizeId(data.orderMode),
        orderModeLabel: data.orderMode?.name || "",
        category: normalizeId(data.category),
        categoryLabel: data.category?.name || "",
        paperType: normalizeId(data.paperType),
        paperTypeLabel: data.paperType?.name || "",
        batches: (data.batches || []).map((d) => {
          const convertToMonth = (date) => {
            if (!date) return "";
            const dateObj = new Date(date);
            const month = String(dateObj.getMonth() + 1).padStart(2, "0");
            const year = dateObj.getFullYear();
            return `${month}/${year}`;
          };
          const mfgStr = convertToMonth(d.mfgDate);
          const expStr = convertToMonth(d.expDate);
          // Restore duration: use saved value if present, otherwise calculate from dates
          let duration = d.duration || "";
          if (!duration && mfgStr && expStr) {
            const mfgParts = mfgStr.split("/").map(Number);
            const expParts = expStr.split("/").map(Number);
            // The manufacturing month counts as month 1 (as the batch window and the SOB form count it)
            const diffMonths = (expParts[1] - mfgParts[1]) * 12 + (expParts[0] - mfgParts[0]) + 1;
            if (validityChoices.includes(String(diffMonths))) {
              duration = String(diffMonths);
            }
          }
          return {
            ...d,
            productId: normalizeId(d.productId) || normalizeId(data.product),
            expDate: expStr,
            mfgDate: mfgStr,
            duration,
          };
        }),
        isBatchRequired: (Array.isArray(data.batches) && data.batches.length > 0) || String(data.isBatchRequired).toLowerCase() === "true" || String(data.isBatchRequired).toLowerCase() === "yes" ? "true" : "false",
        batchCreationMode: data.batchCreationMode || "auto",
        etc: data.etc !== undefined && data.etc !== null ? data.etc : "",
      };

      setOrderReceived((prev) => {
        const newState = {
          ...prev,
          ..._.cloneDeep(fetchedData),
          // Sync deliveryAtAddress if missing but deliveryAt is consignee
          ...((fetchedData.deliveryAt === "consignee" && (!fetchedData.deliveryAtAddress || fetchedData.deliveryAtAddress === "")) ? {
            deliveryAtAddress: fetchedData.consigneeAddress || ""
          } : {})
        };
        return newState;
      });
      if (fetchedData.product && fetchedData.gsm) {
        setIsGsmDisabled(true);
      }
      if (fetchedData.product && fetchedData.client) {
        setIsClientDisabled(true);
      }
      if (fetchedData.rate !== undefined && fetchedData.rate !== null && fetchedData.rate !== "") {
        setRateBaseline(String(fetchedData.rate));
      }
      if (fetchedData.gsm !== undefined && fetchedData.gsm !== null && fetchedData.gsm !== "") {
        setGsmBaseline(String(fetchedData.gsm));
      }
      setInitialOrderReceived(_.cloneDeep(fetchedData));
      setHasConvertedJobCard(!isReadOnlyProp && Boolean(data.jobCardGenerated));
    },
    enabled: !!id,
  });


  // Helper to parse MM/YYYY to Date object
  const parseMonthYear = (str) => {
    if (!str || !/^\d{2}\/\d{4}$/.test(str)) return null;
    const [month, year] = str.split("/").map(Number);
    if (month < 1 || month > 12) return null;
    return new Date(year, month - 1, 1);
  };

  const validate = () => {
    let newErrors = {};
    const totalQty = cleanNum(orderReceived.totalQuantity);
    let batchErrors = [];

    if (id) {
      // Only when editing
      const statusValue = String(orderReceived.status); // 0=Inactive,1=Active,2=Deleted
      const orderStatusValue = orderReceived.orderReceivedStatus; // "pending" or "complete"

      if (
        isCompleteStatus(orderStatusValue) &&
        (statusValue === "0" || statusValue === "2")
      ) {
        newErrors.status = "Please select Active status .";
      }
    }

    // Compute remaining quantity
    const totalBatchQty = orderReceived.batches.reduce(
      (sum, batch) => sum + cleanNum(batch.qty),
      0
    );
    const remainingQty = totalQty - totalBatchQty;

    // Main field validations
    // Date - Min: 2000, Max: 2099, MM: 1-12, DD: 1-31
    if (orderReceived.date) {
      if (orderReceived.date.includes("/")) {
        newErrors.date = "Please enter a valid date (DD/MM/YYYY).";
      } else {
        const [, m, d] = orderReceived.date.split("-").map(Number);
        if (m < 1 || m > 12) {
          newErrors.date = "Month must be between 01 and 12.";
        } else if (d < 1 || d > 31) {
          newErrors.date = "Day must be between 01 and 31.";
        } else {
          const dateObj = new Date(orderReceived.date);
          const year = dateObj.getFullYear();
          if (isNaN(year)) {
            newErrors.date = "Please enter a valid date (DD/MM/YYYY).";
          } else if (year < 2000 || year > 2099) {
            newErrors.date = "Invalid year. Please enter a year between 2000 and 2099.";
          } else {
            // 6-day restriction: date must be >= 6 days ago (start of day) and <= today (end of day)
            const todayEnd = new Date();
            todayEnd.setHours(23, 59, 59, 999);
            // compute local date for 6 days ago in YYYY-MM-DD format
            const sixDaysAgoStart = sixDaysAgoStr ? new Date(sixDaysAgoStr) : null;
            if (sixDaysAgoStart) sixDaysAgoStart.setHours(0, 0, 0, 0);
            if (dateObj > todayEnd) {
              newErrors.date = "Future dates are not allowed.";
            } else if (!id && sixDaysAgoStart && dateObj < sixDaysAgoStart) {
              // A new order's limit only, as the server: an older order is still edited
              newErrors.date = `Order Date must be within the last ${maxDaysBack} days from the current date.`;
            }
          }
        }
      }
    }



    if (orderReceived.isBatchRequired === "true" && remainingQty !== 0) {
      newErrors.noOfBatches = `Total Quantity must be equal to the total Batch Quantity. Please adjust the batch quantities accordingly.`;
    }

    if (!orderReceived.products || orderReceived.products.length === 0) newErrors.products = "At least one product is required.";
    if (!orderReceived.client) newErrors.client = "Client Name is required.";
    // poNo - Required, Max: 50, No Emojis
    if (!orderReceived.poNo) {
      newErrors.poNo = "PO No is required.";
    }

    if (!orderReceived.poDate) {
      newErrors.poDate = "PO Date is required.";
    } else {
      if (orderReceived.poDate.includes("/")) {
        newErrors.poDate = "Please enter a valid date (DD/MM/YYYY).";
      } else {
        const [, m, d] = orderReceived.poDate.split("-").map(Number);
        if (m < 1 || m > 12) {
          newErrors.poDate = "Month must be between 01 and 12.";
        } else if (d < 1 || d > 31) {
          newErrors.poDate = "Day must be between 01 and 31.";
        } else {
          const poDateObj = new Date(orderReceived.poDate);
          const poYear = poDateObj.getFullYear();
          if (isNaN(poYear)) {
            newErrors.poDate = "Please enter a valid date (DD/MM/YYYY).";
          } else if (poYear < 2000 || poYear > 2099) {
            newErrors.poDate = "Invalid year. Please enter a year between 2000 and 2099.";
          } else if (orderReceived.poDate > today) {
            // Whole days in India's calendar (YYYY-MM-DD), as the server counts them: a date has no time, so comparing it with
            // the clock called today's PO date "in the future" between midnight and 5:30 in the morning
            newErrors.poDate = "PO Date cannot be in the future.";
          } else if (!id && /^\d{4}-\d{2}-\d{2}$/.test(orderReceived.date || "") && orderReceived.poDate > orderReceived.date) {
            // The client's PO comes first (the server refuses a new order whose PO is dated after the order)
            newErrors.poDate = "PO Date cannot be after the Order Date.";
          } else {
            // The same whole-day comparison for the months-back limit (threeMonthsAgoStr: that many months back, in the company's calendar; the setting orders.po_max_months_back)
            // A new order's only, as the server
            if (!id && threeMonthsAgoStr && orderReceived.poDate < threeMonthsAgoStr) {
              newErrors.poDate = `PO Date cannot be older than ${poMonthsBack} months.`;
            }
          }
        }
      }
    }
    if (!orderReceived.orderMode)
      newErrors.orderMode = "Order Mode is required.";
    if (!orderReceived.category) newErrors.category = "Category is required.";

    // totalQuantity - Min: 1, Max: 9 digits, Numeric
    if (!orderReceived.totalQuantity) {
      newErrors.totalQuantity = "Total Quantity is required.";
    } else if (String(orderReceived.totalQuantity).length > 8) {
      newErrors.totalQuantity = "Total Quantity must not exceed 8 digits.";
    } else if (cleanNum(orderReceived.totalQuantity) <= 0) {
      newErrors.totalQuantity = "Total Quantity must be more than 0.";
    }

    if (!orderReceived.paperType)
      newErrors.paperType = "Paper Type is required.";

    // gsm - Min: 2, Max: 3 digits, Numeric
    if (!orderReceived.gsm) {
      newErrors.gsm = "Gsm is required.";
    } else if (isNaN(Number(orderReceived.gsm))) {
      newErrors.gsm = "GSM must be a numeric value.";
    } else if (Number(orderReceived.gsm) < 1) {
      newErrors.gsm = "GSM must be more than 0.";
    } else if (Number(orderReceived.gsm) < 10) {
      // By value, not by characters: 001 and 05 have 3 and 2 characters but are the numbers 1 and 5
      newErrors.gsm = "GSM must be at least 2 digits.";
    } else if (Number(orderReceived.gsm) > 2000) {
      newErrors.gsm = "GSM is at most 2000.";
    }

    // etc - Numeric, 1 to the most days to deliver (the settings)
    if (orderReceived.etc !== undefined && orderReceived.etc !== null && orderReceived.etc !== "") {
      const etcNum = Number(orderReceived.etc);
      if (isNaN(etcNum) || etcNum < 1 || etcNum > maxEtc) {
        newErrors.etc = `ETC must be a number between 1 and ${maxEtc}.`;
      }
    }

    // noOfBatches - Min: 1, Max: 5 digits, Numeric
    if (orderReceived.isBatchRequired === "true") {
      if (!orderReceived.noOfBatches || Number(orderReceived.noOfBatches) <= 0) {
        newErrors.noOfBatches = "No. of Batches is required.";
      } else if (String(orderReceived.noOfBatches).length > 5) {
        newErrors.noOfBatches = "No. of Batches must not exceed 5 digits.";
      }
    }

    // extraNotes - Max: 2000, as the server keeps them
    if (orderReceived.extraNotes) {
      if (orderReceived.extraNotes.length > 2000) {
        newErrors.extraNotes = "Extra Notes must not exceed 2000 characters.";
      }
    }
    if (!orderReceived.deliveryAt)
      newErrors.deliveryAt = "Delivery At is required.";
    if (orderReceived.deliveryAt === "consignee") {
      if (!orderReceived.consigneeName)
        newErrors.consigneeName = "Name is required.";
      if (!orderReceived.consigneeAddress)
        newErrors.consigneeAddress = "Address is required.";
    }
    if (["factory", "office", "other"].includes(orderReceived.deliveryAt)) {
      if (!orderReceived.deliveryAtAddress || !orderReceived.deliveryAtAddress.trim()) {
        newErrors.deliveryAtAddress = "Delivery At Address is required.";
      }
    }
    if (!orderReceived.status)
      newErrors.status = "Status is required.";

    if (orderReceived.artWorkNumber) {
      if (orderReceived.artWorkNumber.length > 20) {
        newErrors.artWorkNumber = "maximum 20 characters allowed";
      }
    }
    const currentMonthStart = new Date();
    currentMonthStart.setHours(0, 0, 0, 0);
    currentMonthStart.setDate(1);

    // Batch validations
    if (orderReceived.isBatchRequired === "true" && orderReceived.noOfBatches > 0) {
      if (Number(orderReceived.noOfBatches) > totalQty) {
        newErrors.totalQuantity = `Total quantity is required`;
      }

      orderReceived.batches.forEach((batch, index) => {
        let err = {};
        const isManual = orderReceived.batchCreationMode === "manual";
        const hasBatchName = batch.batchName && batch.batchName.trim() !== "";

        // Batch name
        if (!batch.batchName && !isManual) {
          err.batchName = "Batch Name is required.";
        } else if (batch.batchName && batch.batchName.length > 40) {
          err.batchName = "Max 40 characters.";
        } else if (hasBatchName) {
          const currentName = batch.batchName.trim().toLowerCase();
          const isDuplicate = orderReceived.batches.some(
            (b, i) => i !== index && b.batchName?.trim()?.toLowerCase() === currentName
          );
          if (isDuplicate) err.batchName = "Batch Name must be unique.";
        }

        // Quantity
        const batchQty = cleanNum(batch.qty);
        if (!batch.qty && !isManual) {
          err.qty = "Quantity is required.";
        } else if (batch.qty && batchQty <= 0) {
          err.qty = "Quantity must be greater than 0.";
        } else if (batchQty > totalQty) {
          err.qty = `Quantity cannot exceed Total Quantity (${totalQty.toLocaleString()}).`;
        }

        // Mfg Date validation
        const isMfgRequired = !isManual || hasBatchName;
        if (!batch.mfgDate && isMfgRequired) {
          err.mfgDate = "Mfg Date is required.";
        } else if (batch.mfgDate && batch.mfgDate !== "/") {
          const mfg = parseMonthYear(batch.mfgDate);
          if (!mfg) {
            err.mfgDate = "Invalid format (MM/YYYY).";
          } else {
            const limitDate = new Date();
            limitDate.setMonth(limitDate.getMonth() - (mfgMonthsBack ?? 1200));
            limitDate.setDate(1);
            limitDate.setHours(0, 0, 0, 0);

            if (mfg < limitDate && batch.mfgDate !== initialOrderReceived?.batches?.[index]?.mfgDate) {
              err.mfgDate = `MFG date should not be more than ${mfgMonthsBack} months old.`;
            }
          }
        }

        // Exp Date validation
        const isExpRequired = !isManual || hasBatchName;
        if (!batch.expDate && isExpRequired) {
          err.expDate = "Exp Date is required.";
        } else if (batch.expDate && batch.expDate !== "/") {
          const exp = parseMonthYear(batch.expDate);
          if (!exp) {
            err.expDate = "Invalid format (MM/YYYY).";
          } else {
            const mfg = parseMonthYear(batch.mfgDate);
            if (mfg && exp <= mfg) {
              err.expDate = "Exp Date must be after Mfg Date.";
            }
          }
        }

        batchErrors[index] = err;
      });

      // Only add batchErrors if there are actual errors
      const hasAnyBatchErrors = batchErrors.some((err) => Object.keys(err).length > 0);
      if (hasAnyBatchErrors) {
        newErrors.batchErrors = batchErrors;
      }
    }

    setErrors(newErrors);
    return newErrors;
  };

  const validateBatchField = (index, name, value, currentBatches = orderReceived.batches) => {
    let newErrors = { ...errors };
    let batchErrors = [...(newErrors.batchErrors || [])];
    if (!batchErrors[index]) batchErrors[index] = {};

    const isManual = orderReceived.batchCreationMode === "manual";
    const batch = { ...currentBatches[index], [name]: value };
    const hasBatchName = batch.batchName && batch.batchName.trim() !== "";

    if (isManual) {
      // Manual Mode: Conditional validations
      let err = {};
      if (hasBatchName) {
        if (batch.batchName.length > 40) {
          err.batchName = "Max 40 characters.";
        } else {
          const currentName = batch.batchName.trim().toLowerCase();
          const isDuplicate = currentBatches.some(
            (b, i) => i !== index && b.batchName?.trim()?.toLowerCase() === currentName
          );
          if (isDuplicate) {
            err.batchName = "Batch Name must be unique.";
          }
        }

        const valNum = cleanNum(batch.qty);
        const totalQty = cleanNum(orderReceived.totalQuantity);
        if (batch.qty && valNum <= 0) {
          err.qty = "Quantity must be greater than 0.";
        } else if (batch.qty && valNum > totalQty) {
          err.qty = `Quantity cannot exceed Total Quantity (${totalQty.toLocaleString()}).`;
        }

        const isMfgEmpty = !batch.mfgDate || batch.mfgDate.trim() === "" || batch.mfgDate.trim() === "/" || batch.mfgDate.includes("_");
        const isExpEmpty = !batch.expDate || batch.expDate.trim() === "" || batch.expDate.trim() === "/" || batch.expDate.includes("_");

        if (isMfgEmpty || isExpEmpty) {
          if (isMfgEmpty) {
            err.mfgDate = "Mfg Date is required.";
          }
          if (isExpEmpty) {
            err.expDate = "Exp Date is required.";
          }
        } else {
          if (batch.mfgDate && batch.mfgDate !== "/") {
            const mfg = parseMonthYear(batch.mfgDate);
            if (!mfg) {
              err.mfgDate = "Invalid format (MM/YYYY).";
            } else {
              const limitDate = new Date();
              limitDate.setMonth(limitDate.getMonth() - (mfgMonthsBack ?? 1200));
              limitDate.setDate(1);
              limitDate.setHours(0, 0, 0, 0);

              if (mfg < limitDate && batch.mfgDate !== initialOrderReceived?.batches?.[index]?.mfgDate) {
                err.mfgDate = `MFG date should not be more than ${mfgMonthsBack} months old.`;
              }
            }
          }

          if (batch.expDate && batch.expDate !== "/") {
            const exp = parseMonthYear(batch.expDate);
            if (!exp) {
              err.expDate = "Invalid format (MM/YYYY).";
            } else {
              const mfg = parseMonthYear(batch.mfgDate);
              if (mfg && exp <= mfg) {
                err.expDate = "Exp Date must be after Mfg Date.";
              }
            }
          }
        }
      }
      batchErrors[index] = err;
    } else {
      // Auto Mode: Original validations (field-by-field updates)
      let err = { ...batchErrors[index] };
      const totalQty = cleanNum(orderReceived.totalQuantity);

      if (name === "batchName") {
        if (value) {
          if (value.length > 40) {
            err.batchName = "Max 40 characters.";
          } else {
            const currentName = value.trim().toLowerCase();
            const isDuplicate = currentBatches.some(
              (b, i) => i !== index && b.batchName?.trim()?.toLowerCase() === currentName
            );
            if (isDuplicate) {
              err.batchName = "Batch Name must be unique.";
            } else {
              delete err.batchName;
            }
          }
        } else {
          delete err.batchName;
        }
      }

      if (name === "qty") {
        const valNum = cleanNum(value);
        if (value !== "" && valNum > totalQty) {
          err.qty = `Quantity cannot exceed Total Quantity (${totalQty.toLocaleString()}).`;
        } else if (value !== "" && valNum <= 0) {
          err.qty = "Quantity must be greater than 0.";
        } else {
          delete err.qty;
        }
      }

      if (name === "mfgDate") {
        const mfgCleaned = (value || "").replace(/ /g, "").trim();
        if (mfgCleaned.length === 7 && !mfgCleaned.includes("_")) {
          const mfg = parseMonthYear(mfgCleaned);
          if (!mfg) {
            err.mfgDate = "Invalid format (MM/YYYY).";
          } else {
            const limitDate = new Date();
            limitDate.setMonth(limitDate.getMonth() - (mfgMonthsBack ?? 1200));
            limitDate.setDate(1);
            limitDate.setHours(0, 0, 0, 0);

            if (mfg < limitDate && value !== initialOrderReceived?.batches?.[index]?.mfgDate) {
              err.mfgDate = `MFG date should not be more than ${mfgMonthsBack} months old.`;
            } else {
              delete err.mfgDate;
            }
          }
        } else {
          delete err.mfgDate;
        }
      }

      if (name === "expDate") {
        const expCleaned = (value || "").replace(/ /g, "").trim();
        if (expCleaned.length === 7 && !expCleaned.includes("_")) {
          const exp = parseMonthYear(expCleaned);
          if (!exp) {
            err.expDate = "Invalid format (MM/YYYY).";
          } else {
            const mfg = parseMonthYear(batch.mfgDate);
            if (mfg && exp <= mfg) {
              err.expDate = "Exp Date must be after Mfg Date.";
            } else {
              delete err.expDate;
            }
          }
        } else {
          delete err.expDate;
        }
      }

      batchErrors[index] = err;
    }

    newErrors.batchErrors = batchErrors;
    setErrors(newErrors);
    return newErrors;
  };

  const isDirty = id ? !_.isEqual(orderReceived, initialOrderReceived) : true;

  const prepareBatchesForAPI = (batches) => {
    if (orderReceived.isBatchRequired === "false") return [];
    return batches.map((batch) => ({
      ...batch,
      qty: cleanNum(batch.qty),
      mfgDate: parseMonthYear(batch.mfgDate),
      expDate: parseMonthYear(batch.expDate),
    }));
  };

  // The duplicate PO warning (as SAP's): the same client, PO and product as an open order is asked about, then taken
  const [confirm, confirmDialog] = useConfirm();
  const createOrder = async (payload) => {
    try {
      return await orderReceivedService.create(payload);
    } catch (err) {
      if (err?.data?.errorCode !== "DUPLICATE_PO") throw err;
      const again = await confirm({ title: "This PO already has this product", text: err.message, action: "Take it again", cancel: "Go back" });
      if (!again) throw Object.assign(new Error("Not saved: the order was not taken again"), { data: err.data });
      return orderReceivedService.create({ ...payload, confirmDuplicate: true });
    }
  };

  // Use centralized form submit hook
  const { submit } = useFormSubmit({
    createFn: createOrder,
    // The reasons asked so far go with it; the refusal's code is kept for onError
    updateFn: (docId, payload) => orderReceivedService.update(docId, { ...payload, ...completeReasons.current }).catch((e) => {
      refusalCode.current = e?.data?.errorCode || e?.response?.data?.errorCode || null;
      throw e;
    }),
    id,
    setSubmitting: setLoading,
    setErrors,
    validate: () => validate(),
    transformData: (data) => {
      // Post-completion limited edit: only the whitelisted fields reach the
      // backend so untouched fields can never be overwritten. orderReceivedStatus
      // remains editable so the user can flip pending <-> complete.
      if (isLimitedEdit) {
        const limitedPayload = {
          // Its version: two people changing it at once are told, not overwritten
          __v: data.__v,
          totalQuantity: data.totalQuantity === "" || data.totalQuantity === null || data.totalQuantity === undefined ? null : Number(data.totalQuantity),
          isBatchRequired: data.isBatchRequired,
          batchCreationMode: data.batchCreationMode,
          batches: prepareBatchesForAPI(data.batches),
          noOfBatches: data.noOfBatches,
          orderReceivedStatus: data.orderReceivedStatus,
          extraNotes: data.extraNotes,
          comment: data.comment,
          artWorkNumber: data.artWorkNumber,
        };
        if (mayEditEtc && data.etc !== undefined) {
          limitedPayload.etc = data.etc;
        }
        return limitedPayload;
      }

      const payload = {
        ...data,
        batches: prepareBatchesForAPI(data.batches),
      };

      if (payload.product) {
        payload.products = [payload.product];
      } else {
        delete payload.product;
        if (!payload.products || payload.products.length === 0) {
          delete payload.products;
        }
      }

      if (!payload.artWork || payload.artWork === "") {
        payload.artWork = (orderReceived && orderReceived.artWork) || (searchJobType === "repeat" ? "repeat" : "new");
      }

      const isMongoId = (val) => typeof val === "string" && /^[0-9a-fA-F]{24}$/.test(val.trim());

      // Resolve paperType if it is a string name (e.g. "FBB")
      if (payload.paperType && !isMongoId(payload.paperType)) {
        const found = allPaperTypes.find(
          (pt) =>
            (pt.name || "").trim().toLowerCase() === String(payload.paperType).trim().toLowerCase() ||
            (pt.paperTypeName || "").trim().toLowerCase() === String(payload.paperType).trim().toLowerCase()
        );
        if (found?._id) {
          payload.paperType = String(found._id);
        } else {
          delete payload.paperType;
        }
      }
      if (!payload.paperType || !isMongoId(payload.paperType)) delete payload.paperType;

      if (!payload.orderMode || !isMongoId(payload.orderMode)) delete payload.orderMode;
      if (!payload.client || !isMongoId(payload.client)) delete payload.client;
      if (!payload.category || !isMongoId(payload.category)) delete payload.category;
      if (payload.product && !isMongoId(payload.product)) delete payload.product;

      if (!payload.poDate || payload.poDate === "") delete payload.poDate;
      if (!payload.poNo || payload.poNo === "") delete payload.poNo;

      if (payload.gsm === "" || payload.gsm === null || payload.gsm === undefined) {
        delete payload.gsm;
      } else {
        payload.gsm = Number(payload.gsm);
      }

      if (payload.totalQuantity === "" || payload.totalQuantity === null || payload.totalQuantity === undefined) {
        delete payload.totalQuantity;
      } else {
        payload.totalQuantity = Number(payload.totalQuantity);
      }

      if (payload.rate === "" || payload.rate === null || payload.rate === undefined) {
        delete payload.rate;
      } else {
        payload.rate = Number(payload.rate);
      }

      if (rateBaseline !== null && rateBaseline !== undefined && rateBaseline !== "") {
        payload.rateBaseline = Number(rateBaseline);
      }
      if (rateChangeReason) {
        payload.rateChangeReason = rateChangeReason;
      }
      if (gsmBaseline !== null && gsmBaseline !== undefined && gsmBaseline !== "") {
        payload.gsmBaseline = Number(gsmBaseline);
      }
      if (gsmChangeReason) {
        payload.gsmChangeReason = gsmChangeReason;
      }

      if (!payload.artWorkNumber || payload.artWorkNumber === "") {
        delete payload.artWorkNumber;
      }

      if (payload.etc !== undefined && payload.etc !== null && payload.etc !== "") {
        payload.etc = Number(payload.etc);
      } else {
        // None given: the company's default days to deliver (its setting, applied by the server)
        delete payload.etc;
      }

      delete payload.clientLabel;
      delete payload.productLabel;
      delete payload.orderModeLabel;
      delete payload.categoryLabel;
      delete payload.paperTypeLabel;
      delete payload.productsLabels;

      return payload;
    },
    onSuccess: (res, msg) => {
      showSuccess("Success", msg);
      // Saved: back to the list (owner 2026-12-25: the order's own page is removed; this form is the order's page)
      completeReasons.current = {};
      if (typeof onClose === "function") onClose();
      else navigate("/order-received", { replace: true });
    },
    onError: (msg) => {
      const code = refusalCode.current;
      refusalCode.current = null;
      if (COMPLETE_ASKS[code]) { setAsking({ code, message: msg }); return; }
      showError("Error", msg);
    },
  });

  const handleSubmit = () => submit(orderReceived);
  // Complete refused over the credit limit or sooner than the lead time: its reason given, sent again
  const answerAsk = (reason) => {
    completeReasons.current = { ...completeReasons.current, [COMPLETE_ASKS[asking.code].field]: reason };
    setAsking(null);
    submit(orderReceived);
  };

  const selectedDeliveryAtAddress = clients.find((item) => {
    return item._id === orderReceived.client;
  });

  // Sync selected factory unit name and radio option on load or client change
  useEffect(() => {
    if (orderReceived.deliveryAt === "factory" && selectedDeliveryAtAddress) {
      const mainAddr = selectedDeliveryAtAddress.factoryAddress || "";
      if (orderReceived.deliveryAtAddress && orderReceived.deliveryAtAddress.trim() === mainAddr.trim()) {
        setSelectedFactoryName("Main Factory");
        setSelectedFactoryOption("main");
      } else {
        const units = selectedDeliveryAtAddress.factoryUnits || [];
        const foundIndex = units.findIndex((unit) => {
          const addressParts = [
            unit.address,
            unit.city?.name || unit.city,
            unit.state?.name || unit.state,
            unit.pincode,
          ].filter(Boolean);
          let addr = addressParts.join(", ");
          if (unit.pincode && addr.endsWith(unit.pincode)) {
            addr = addr.replace(new RegExp(`,\\s*${unit.pincode}$`), ` - ${unit.pincode}`);
          }
          return addr.trim() === (orderReceived.deliveryAtAddress || "").trim();
        });
        if (foundIndex !== -1) {
          setSelectedFactoryName(units[foundIndex].unitName || `Factory Unit ${foundIndex + 1}`);
          setSelectedFactoryOption(`unit_${foundIndex}`);
        }
      }
    }
  }, [orderReceived.deliveryAt, orderReceived.deliveryAtAddress, selectedDeliveryAtAddress]);

  const totalQty = cleanNum(orderReceived?.totalQuantity);
  const usedQty = (orderReceived?.batches || []).reduce(
    (sum, batch) => sum + cleanNum(batch.qty),
    0
  );
  const rawRemainingQty = totalQty - usedQty;
  const displayRemainingQty = Math.max(rawRemainingQty, 0);

  const handleBatchRequiredToggle = (val) => {
    if (val === "true") {
      const totalQty = cleanNum(orderReceived.totalQuantity);
      if (totalQty <= 0) {
        setErrors((prev) => ({ ...prev, totalQuantity: "Total quantity is required." }));
        return;
      }
    }

    if (val === "false" && orderReceived.batches?.length > 0) {
      setIsBatchDisableConfirmOpen(true);
    } else {
      setOrderReceived((prev) => ({
        ...prev,
        isBatchRequired: val,
        ...(val === "false" && {
          noOfBatches: 0,
          batches: [],
          batchCreationMode: "auto",
        }),
      }));
      if (val === "true") {
        setTempBatchMode("auto"); // Default selection
        setIsBatchModeModalOpen(true);
      }
    }
  };


  return (
    <>
      {confirmDialog}
      <Helmet>
        <title>
          {isFormFullyReadOnly ? "View" : id ? "Update" : "Create"} Order Received | Parthoffset
        </title>
      </Helmet>
      <FormLayout>
        <SectionLayout>
          <SimpleGrid columns={{ base: 1, sm: 2, md: 3, lg: 4 }} spacing={2} w="100%">
            <FormControl isRequired isInvalid={errors.date}>
              <CustomFormLabel>Date</CustomFormLabel>
              <InputGroup>
                <InputMask
                  mask="99/99/9999"
                  
                  value={orderReceived.date ? toDisplayDate(orderReceived.date) : ""}
                  onChange={(e) => {
                    const rawValue = e.target.value;
                    const stateVal = toStateDate(rawValue);

                    setOrderReceived({
                      ...orderReceived,
                      date: stateVal,
                    });

                  
                    if (errors.date) {
                      setErrors((prev) => ({ ...prev, date: "" }));
                    }
                  }}
                  disabled={isReadOnly}
                >
                  {(inputProps) => (
                    <CustomInput
                      {...inputProps}
                      placeholder="DD/MM/YYYY"
                      collection={"orderReceived"}
                      objectId={id}
                  
                      style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      isReadOnly={isReadOnly}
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
                    onClick={() => !isReadOnly && dateInputRef.current?.showPicker()}
                    cursor={isReadOnly ? "default" : "pointer"}
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    h="100%"
                    px={2}
                    tabIndex={-1}
                    aria-hidden="true"
                  >
                    <CalendarIcon color="gray.600" focusable={false} />
                  </Box>
                  <input
                    type="date"
                    ref={dateInputRef}
                    max={today}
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
                      setOrderReceived({
                        ...orderReceived,
                        date: selectedDate,
                      });

                      
                      if (errors.date) {
                        setErrors((prev) => ({ ...prev, date: "" }));
                      }
                    }}
                  />
                </InputRightElement>
              </InputGroup>
              {errors.date && (
                <FormErrorMessage color="red">{errors.date}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.products}>
              <CustomFormLabel>Products</CustomFormLabel>
              <InlineSearchSelect
                ref={productsRef}
                placeholder="Select Product"
                options={productOptions}
                onSearch={searchProducts}
                onOpen={() => browseProducts()}
                value={orderReceived.product || ""}
                populatedLabel={orderReceived.productLabel || ""}
                onChange={(selectedValue) => {
                  const match = products.find(
                    (p) => String(normalizeId(p._id)) === String(selectedValue)
                  );
                  const productName = match?.productName || "";
                  const productCode = match?.productCode || "";
                  const productCategory = match?.category ? normalizeId(match.category) : "";
                  const productGsm = match?.gsm !== undefined && match?.gsm !== null ? match.gsm : "";
                  const productClient = match?.client ? normalizeId(match.client) : "";
                  const matchedClientObj = clients.find((c) => String(c._id) === String(productClient));
                  const clientName = matchedClientObj ? matchedClientObj.clientName : (typeof match?.client === "object" ? match?.client?.clientName : "");

                  const displayLabel = productCode ? `${productCode} - ${productName}` : productName;

                  const baseRate = match?.rate !== undefined && match?.rate !== null && match?.rate !== "" ? String(match.rate) : "";
                  const baseGsm = match?.gsm !== undefined && match?.gsm !== null && match?.gsm !== "" ? String(match.gsm) : "";
                  setRateBaseline(baseRate || null);
                  setGsmBaseline(baseGsm || null);

                  setIsCategoryDisabled(false);
                  setIsClientDisabled(!!productClient);
                  setIsGsmDisabled(false);
                  setOrderReceived((prev) => ({
                    ...prev,
                    product: selectedValue,
                    productLabel: displayLabel,
                    products: selectedValue ? [selectedValue] : [],
                    productsLabels: displayLabel ? [displayLabel] : [],
                    ...(productCategory ? { category: productCategory } : {}),
                    ...(productGsm !== undefined && productGsm !== null && productGsm !== "" ? { gsm: productGsm } : {}),
                    ...(match?.rate !== undefined && match?.rate !== null && match?.rate !== "" ? { rate: String(match.rate) } : {}),
                    ...(productClient ? { client: productClient, clientLabel: clientName } : {}),
                  }));

                  if (errors.products) setErrors((prev) => ({ ...prev, products: "" }));
                  if (productCategory && errors.category) setErrors((prev) => ({ ...prev, category: "" }));
                  if (errors.gsm) setErrors((prev) => ({ ...prev, gsm: "" }));
                  if (productClient && errors.client) setErrors((prev) => ({ ...prev, client: "" }));
                }}
                onAddNew={() => setIsProductOpen(true)}
                addNewLabel="Add New Product"
                isReadOnly={isReadOnly || (isRepeatJobMode && Boolean(orderReceived.product))}
                isInvalid={!!errors.products}
              />
              {errors.products && (
                <FormErrorMessage>{errors.products}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.client}>
              <CustomFormLabel>Client Name</CustomFormLabel>
              <InlineSearchSelect
                ref={clientsRef}
                placeholder="Select Client Name"
                value={orderReceived.client || ""}
                populatedLabel={orderReceived.clientLabel || ""}
                options={clientOptions}
                onSearch={searchClients}
                onOpen={() => browseClients()}
                onChange={(value) => {
                  setIsClientDisabled(false);
                  setOrderReceived({
                    ...orderReceived,
                    client: value,
                    // Reset delivery fields when client changes
                    deliveryAt: "",
                    deliveryAtAddress: "",
                    consigneeName: "",
                    consigneeAddress: "",
                    consigneeGst: "",
                  });
                  // Reset factory selection state
                  setSelectedFactoryName("");
                  setSelectedFactoryOption("main");
                }}
                onAddNew={() => setIsClientOpen(true)}
                addNewLabel="Add New Client Name"
                isReadOnly={isReadOnly || isClientDisabled || (isRepeatJobMode && Boolean(orderReceived.client))}
                isInvalid={!!errors.client}
              />
              {errors.client && (
                <FormErrorMessage>{errors.client}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.poNo}>
              <CustomFormLabel>P.O. NO</CustomFormLabel>
              <CustomInput
                placeholder="Enter P.O. NO"
                value={orderReceived.poNo}
                onChange={(e) => {
                  const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                  if (val.length <= 50) {
                    setOrderReceived({
                      ...orderReceived,
                      poNo: val,
                    });
                    if (errors.poNo) setErrors({ ...errors, poNo: "" });
                  }
                }}
                maxLength={50}
                isReadOnly={isReadOnly}
              />
              {errors.poNo && (
                <FormErrorMessage>{errors.poNo}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.poDate}>
              <CustomFormLabel>P.O. Date</CustomFormLabel>
              <InputGroup>
                <InputMask
                  mask="99/99/9999"
                  value={toDisplayDate(orderReceived.poDate)}
                  onChange={(e) => {
                    const stateVal = toStateDate(e.target.value);
                    setOrderReceived({
                      ...orderReceived,
                      poDate: stateVal,
                    });
                  }}
                  disabled={isReadOnly}
                >
                  {(inputProps) => (
                    <CustomInput
                      {...inputProps}
                      placeholder="DD/MM/YYYY"
                      isReadOnly={isReadOnly}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          poDateInputRef.current?.showPicker();
                        }
                      }}
                    />
                  )}
                </InputMask>
                <InputRightElement h="1.5rem">
                  <Box
                    onClick={() => !isReadOnly && poDateInputRef.current?.showPicker()}
                    cursor={isReadOnly ? "default" : "pointer"}
                    display="flex"
                    alignItems="center"
                    justifyContent="center"
                    h="100%"
                    px={2}
                    tabIndex={-1}
                    aria-hidden="true"
                  >
                    <CalendarIcon color="gray.600" focusable={false} />
                  </Box>
                  <input
                    type="date"
                    ref={poDateInputRef}
                    max={!id && /^\d{4}-\d{2}-\d{2}$/.test(orderReceived.date || "") && orderReceived.date < today ? orderReceived.date : today}
                    min={threeMonthsAgoStr}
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
                      setOrderReceived({
                        ...orderReceived,
                        poDate: e.target.value,
                      });
                    }}
                  />
                </InputRightElement>
              </InputGroup>
              {errors.poDate && (
                <FormErrorMessage color="red">{errors.poDate}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.orderMode}>
              <CustomFormLabel>Order Mode</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Order Mode"
                value={orderReceived.orderMode || ""}
                onChange={(e) => {
                  setOrderReceived({
                    ...orderReceived,
                    orderMode: e.target.value,
                  });
                }}
                isReadOnly={isReadOnly}
              >
                {orderModes?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
                {orderReceived.orderMode && !orderModes?.find(o => o._id === orderReceived.orderMode) && (
                  <option value={orderReceived.orderMode}>{orderReceived.orderModeLabel || "Unknown Mode"}</option>
                )}
              </CustomSelect>
              {errors.orderMode && (
                <FormErrorMessage>{errors.orderMode}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.category}>
              <CustomFormLabel>Category</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder="Select Category"
                value={orderReceived.category || ""}
                onChange={(e) => {
                  const newCategoryId = e.target.value;
                  const newCategory = categories.find((c) => c._id === newCategoryId);
                  const allowedPaperTypeIds = (newCategory?.allowedPaperTypes || []).map((id) =>
                    typeof id === "object" ? id._id?.toString() : id?.toString()
                  );
                  // Clear paperType if not in new category's allowed list
                  const currentPaperType = orderReceived.paperType;
                  const shouldClearPaperType = currentPaperType && allowedPaperTypeIds.length > 0 &&
                    !allowedPaperTypeIds.includes(currentPaperType?.toString());

                  setOrderReceived({
                    ...orderReceived,
                    category: newCategoryId,
                    ...(shouldClearPaperType && { paperType: "", paperTypeLabel: "" }),
                  });
                }}
                isReadOnly={isReadOnly || isCategoryDisabled || (isRepeatJobMode && Boolean(orderReceived.category))}
              >

                {categories?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
                {orderReceived.category && !categories?.find(o => o._id === orderReceived.category) && (
                  <option value={orderReceived.category}>{orderReceived.categoryLabel || "Unknown Category"}</option>
                )}
              </CustomSelect>
              {errors.category && (
                <FormErrorMessage>{errors.category}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.totalQuantity}>
              <CustomFormLabel>Total Quantity</CustomFormLabel>
              <CustomInput
                placeholder="Enter total quantity"
                type="number"
                value={orderReceived.totalQuantity ?? ""}
                onKeyDown={(e) => {
                  if ([".", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => {
                  const raw = e.target.value.replace(/[^0-9]/g, "");
                  if (raw.length <= 8) {
                    const newTotal = Number(raw) || 0;
                    let updatedBatches = [...(orderReceived.batches || [])];

                    // If batches exist, redistribute the new total across them
                    if (orderReceived.isBatchRequired === "true" && updatedBatches.length > 0) {
                      const count = updatedBatches.length;
                      const baseQty = Math.floor(newTotal / count);
                      const remainder = newTotal % count;

                      updatedBatches = updatedBatches.map((batch, i) => ({
                        ...batch,
                        qty: i === count - 1 ? baseQty + remainder : baseQty,
                      }));
                    }

                    setOrderReceived({
                      ...orderReceived,
                      totalQuantity: raw,
                      batches: updatedBatches,
                    });
                  }
                  // Clear mismatch error if total quantity is changed to match
                  if (errors.totalBatchMismatch) {
                    setErrors((prev) => ({ ...prev, totalBatchMismatch: null }));
                  }
                  // Clear the proactive "Please enter Quantity" error if quantity is now > 0
                  if (Number(raw) > 0) {
                    setErrors((prev) => {
                      const updatedBatchErrors = (prev.batchErrors || []).map((err) => {
                        const { qty: _qty, ...rest } = err;
                        return rest;
                      });
                      return {
                        ...prev,
                        noOfBatches: null,
                        totalQuantity: null,
                        batchErrors: updatedBatchErrors,
                      };
                    });
                  }
                }}
                maxLength={8}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                isReadOnly={isQuantityFieldReadOnly}
              />
              {errors.totalQuantity && (
                <FormErrorMessage>{errors.totalQuantity}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isInvalid={errors.noOfBatches}>
              <CustomFormLabel>Is batch required?</CustomFormLabel>
              <Flex align="center" gap={4}>
                <RadioGroup
                  onChange={(val) => handleBatchRequiredToggle(val)}
                  value={orderReceived.isBatchRequired}
                  isDisabled={isQuantityFieldReadOnly}
                >
                  <Stack direction="row">
                    <Radio ref={batchYesRadioRef} value="true">
                      Yes
                    </Radio>
                    <Radio ref={batchNoRadioRef} value="false">
                      No
                    </Radio>
                  </Stack>
                </RadioGroup>
                {orderReceived.isBatchRequired === "true" && !isQuantityFieldReadOnly && (
                  <CustomIconButton
                    icon={<BiSolidPencil size="14px" color="#275B9B" />}
                    onClick={() => setIsBatchModalOpen(true)}
                    aria-label="Edit Batches"
                    size="xs"
                    h="1.5rem"
                    w="1.5rem"
                    minW="1.5rem"
                    variant="ghost"
                  />
                )}
                {orderReceived.isBatchRequired === "true" && (
                  <Text fontSize="11px" fontWeight="bold" color="blue.600" bg="blue.50" px={2} py={0.5} borderRadius="md" border="1px solid" borderColor="blue.200">
                    {orderReceived.batchCreationMode ? (orderReceived.batchCreationMode === "manual" ? "Manual Batch" : "Auto Batch") : "-"}
                  </Text>
                )}
              </Flex>
              <FormErrorMessage fontSize="11px">{errors.noOfBatches}</FormErrorMessage>
            </FormControl>

            <FormControl isRequired isInvalid={errors.paperType}>
              <CustomFormLabel>Paper Type</CustomFormLabel>
              <CustomSelect isLoading={dropdownsLoading}
                placeholder={orderReceived.category ? "Select Paper Type" : "Select Category first"}
                value={orderReceived.paperType || ""}
                isDisabled={!orderReceived.category}
                onChange={(e) => {
                  const value = e.target.value;
                  const selectedPt = allPaperTypes.find((pt) => String(pt._id) === String(value));
                  setOrderReceived({
                    ...orderReceived,
                    paperType: value,
                    paperTypeLabel: selectedPt?.name || "",
                  });
                }}
                isReadOnly={isReadOnly || (isRepeatJobMode && Boolean(orderReceived.paperType))}
              >

                {paperTypes?.map((o) => (
                  <option key={o._id} value={o._id}>
                    {o.name}
                  </option>
                ))}
                {orderReceived.paperType &&
                  !paperTypes?.some(
                    (o) =>
                      String(o._id) === String(orderReceived.paperType) ||
                      (o.name || "").toLowerCase().trim() === String(orderReceived.paperType).toLowerCase().trim()
                  ) && (
                    <option value={orderReceived.paperType}>
                      {(() => {
                        const isHexId = (str) => /^[0-9a-fA-F]{24}$/.test(String(str || "").trim());
                        if (orderReceived.paperTypeLabel && !isHexId(orderReceived.paperTypeLabel)) {
                          return orderReceived.paperTypeLabel;
                        }
                        const matched = allPaperTypes.find(
                          (pt) =>
                            String(pt._id) === String(orderReceived.paperType) ||
                            (pt.name || "").toLowerCase().trim() === String(orderReceived.paperType).toLowerCase().trim()
                        );
                        if (matched?.name) return matched.name;
                        if (!isHexId(orderReceived.paperType)) return orderReceived.paperType;
                        return "";
                      })()}
                    </option>
                  )}
              </CustomSelect>
              {errors.paperType && (
                <FormErrorMessage>{errors.paperType}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isRequired isInvalid={errors.gsm}>
              <CustomFormLabel>Gsm</CustomFormLabel>
              <CustomInput
                placeholder="Enter gsm"
                type="number"
                value={orderReceived.gsm}
                onKeyDown={(e) => {
                  if ([".", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => {
                  const val = e.target.value.replace(/[^0-9]/g, "");
                  if (val.length > 3) return;
                  setOrderReceived({
                    ...orderReceived,
                    gsm: val,
                  });
                }}
                maxLength={7} // Max 3 digits + dot + some decimals
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                isReadOnly={isReadOnly || isGsmDisabled || (isRepeatJobMode && Boolean(orderReceived.gsm))}
              />
              {errors.gsm && <FormErrorMessage>{errors.gsm}</FormErrorMessage>}
            </FormControl>

            <FormControl isInvalid={errors.artWorkNumber}>
              <CustomFormLabel>ArtWork Number</CustomFormLabel>
              <CustomInput
                placeholder="Enter ArtWork Number"
                value={orderReceived.artWorkNumber || ""}
                onChange={(e) => {
                  setOrderReceived({
                    ...orderReceived,
                    artWorkNumber: e.target.value,
                  });
                }}
                maxLength={20}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                isReadOnly={isReadOnly || (isRepeatJobMode && Boolean(orderReceived.artWorkNumber))}
              />
              {errors.artWorkNumber && <FormErrorMessage>{errors.artWorkNumber}</FormErrorMessage>}
            </FormControl>

            <FormControl isRequired isInvalid={errors.deliveryAt || errors.deliveryAtAddress || errors.consigneeName || errors.consigneeAddress}>
              <CustomFormLabel>Delivery At</CustomFormLabel>

              {/* Dropdown */}
              <CustomSelect isLoading={dropdownsLoading}
                ref={deliveryAtRef}
                placeholder="Select Delivery At"
                value={orderReceived.deliveryAt || ""}
                onChange={(e) => {
                  const value = e.target.value;

                  let address = "";
                  if (value === "office") {
                    address = selectedDeliveryAtAddress?.officeAddress || "";
                  } else if (value === "factory") {
                    // Check if client has additional factory units
                    const hasFactoryUnits = Array.isArray(selectedDeliveryAtAddress?.factoryUnits) &&
                      selectedDeliveryAtAddress.factoryUnits.length > 0;

                    if (hasFactoryUnits) {
                      prevDeliveryAtRef.current = orderReceived.deliveryAt || "";
                      prevDeliveryAtAddressRef.current = orderReceived.deliveryAtAddress || "";
                      // Open factory selection modal
                      setSelectedFactoryOption("main");
                      setIsFactoryModalOpen(true);
                      setOrderReceived((prev) => ({
                        ...prev,
                        deliveryAt: value,
                        deliveryAtAddress: "",
                        consigneeName: "",
                        consigneeAddress: "",
                        consigneeGst: "",
                      }));
                      return;
                    }
                    address = selectedDeliveryAtAddress?.factoryAddress || "";
                  }

                  setOrderReceived((prev) => ({
                    ...prev,
                    deliveryAt: value,
                    deliveryAtAddress:
                      value === "other"
                        ? ""
                        : value === "consignee"
                          ? prev.consigneeAddress || ""
                          : address,
                    // Clear consignee fields if not selected
                    ...(value !== "consignee" && {
                      consigneeName: "",
                      consigneeAddress: "",
                      consigneeGst: "",
                    }),
                  }));
                  if (value === "consignee") {
                    setIsConsigneeModalOpen(true);
                  }
                }}
                isReadOnly={isReadOnly}
              >
                <option value="office">
                  Office {selectedDeliveryAtAddress?.officeAddress?.trim() ? (
                    <Box
                      as="span"
                      display="inline-flex"
                      alignItems="center"
                      justifyContent="center"
                      bg="#22C55E"
                      color="white"
                      borderRadius="full"
                      w="14px"
                      h="14px"
                      ml={1.5}
                      verticalAlign="middle"
                    >
                      <svg viewBox="0 0 24 24" width="8px" height="8px" stroke="currentColor" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </Box>
                  ) : null}
                </option>
                <option value="factory">
                  Factory {selectedDeliveryAtAddress?.factoryAddress?.trim() ? (
                    <Box
                      as="span"
                      display="inline-flex"
                      alignItems="center"
                      justifyContent="center"
                      bg="#22C55E"
                      color="white"
                      borderRadius="full"
                      w="14px"
                      h="14px"
                      ml={1.5}
                      verticalAlign="middle"
                    >
                      <svg viewBox="0 0 24 24" width="8px" height="8px" stroke="currentColor" strokeWidth="4" fill="none" strokeLinecap="round" strokeLinejoin="round" style={{ display: 'block' }}>
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    </Box>
                  ) : null}
                </option>
                <option value="consignee">Consignee</option>
                <option value="other">Other</option>
              </CustomSelect>

              {/* Input or Read-only display based on selection */}
              {orderReceived.deliveryAt === "consignee" ? (
                <Box
                  mt={2}
                  p={2}
                  border="1px solid"
                  borderColor="blue.200"
                  borderRadius="md"
                  bg="blue.50"
                  position="relative"
                >
                  <Text fontSize="0.7rem" fontWeight="bold" color="blue.700">
                    Consignee Details:
                  </Text>
                  <Text fontSize="0.7rem">
                    <b>Name:</b> {orderReceived.consigneeName}
                  </Text>
                  <Text fontSize="0.7rem">
                    <b>Address:</b> {orderReceived.consigneeAddress}
                  </Text>
                  {orderReceived.consigneeGst && (
                    <Text fontSize="0.7rem">
                      <b>GST:</b> {orderReceived.consigneeGst}
                    </Text>
                  )}
                  {!isReadOnly && (
                    <Button
                      size="xs"
                      colorScheme="blue"
                      variant="outline"
                      position="absolute"
                      top={1}
                      right={1}
                      onClick={() => setIsConsigneeModalOpen(true)}
                      fontSize="0.7rem"
                      h="1.5rem"
                      tabIndex={0}
                    >
                      Edit
                    </Button>
                  )}
                </Box>
              ) : orderReceived.deliveryAt === "factory" &&
                Array.isArray(selectedDeliveryAtAddress?.factoryUnits) &&
                selectedDeliveryAtAddress.factoryUnits.length > 0 ? (
                // Show factory selection info when client has multiple factories
                <Box
                  mt={2}
                  p={2}
                  border="1px solid"
                  borderColor="blue.200"
                  borderRadius="md"
                  bg="blue.50"
                  position="relative"
                >
                  <Text fontSize="0.7rem" fontWeight="bold" color="blue.700">
                    Address:{selectedFactoryName ? ` (${selectedFactoryName})` : ""}
                  </Text>
                  <Text fontSize="0.7rem" mt={1}>
                    {orderReceived.deliveryAtAddress || "No address selected"}
                  </Text>
                  {!isReadOnly && (
                    <Button
                      size="xs"
                      colorScheme="blue"
                      variant="outline"
                      position="absolute"
                      top={1}
                      right={1}
                      onClick={() => {
                        prevDeliveryAtRef.current = orderReceived.deliveryAt || "";
                        prevDeliveryAtAddressRef.current = orderReceived.deliveryAtAddress || "";
                        setIsFactoryModalOpen(true);
                      }}
                      fontSize="0.7rem"
                      h="1.5rem"
                      tabIndex={0}
                    >
                      Change
                    </Button>
                  )}
                </Box>
              ) : (
                orderReceived.deliveryAt && (
                  <CustomInput
                    mt={2}
                    placeholder="Enter delivery at address"
                    as="textarea"
                    value={orderReceived.deliveryAtAddress || ""}
                    onChange={(e) => {
                      const val = e.target.value.replace(/(\u00a9|\u00ae|[\u2000-\u3300]|\ud83c[\ud000-\udfff]|\ud83d[\ud000-\udfff]|\ud83e[\ud000-\udfff])/g, "");
                      if (val.length <= 100) {
                        setOrderReceived({
                          ...orderReceived,
                          deliveryAtAddress: val,
                        });
                      }
                    }}
                    isAddress={true}
                    style={{ fontSize: "0.75rem", minHeight: "1.5rem" }}
                    isReadOnly={
                      isReadOnly ||
                      (orderReceived.deliveryAt === "office" &&
                        selectedDeliveryAtAddress?.officeAddress) ||
                      (orderReceived.deliveryAt === "factory" &&
                        selectedDeliveryAtAddress?.factoryAddress)
                    }
                    maxLength={100}
                  />
                )
              )}

              {errors.deliveryAt && (
                <FormErrorMessage>{errors.deliveryAt}</FormErrorMessage>
              )}
              {errors.deliveryAtAddress && (
                <FormErrorMessage>{errors.deliveryAtAddress}</FormErrorMessage>
              )}
              {errors.consigneeName && (
                <FormErrorMessage>{errors.consigneeName}</FormErrorMessage>
              )}
              {errors.consigneeAddress && (
                <FormErrorMessage>{errors.consigneeAddress}</FormErrorMessage>
              )}
            </FormControl>

            <FormControl isInvalid={errors.extraNotes}>
              <CustomFormLabel>Extra Notes</CustomFormLabel>
              <CustomInput
                placeholder="Enter extra notes"
                as={"textarea"}
                value={orderReceived.extraNotes || ""}
                onChange={(e) => {
                  setOrderReceived({
                    ...orderReceived,
                    extraNotes: e.target.value,
                  });
                }}
                maxLength={2000}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
                isReadOnly={isReadOnly}
              />
              {errors.extraNotes && <FormErrorMessage>{errors.extraNotes}</FormErrorMessage>}
            </FormControl>

            <FormControl isInvalid={errors.etc}>
              <CustomFormLabel>ETC (Estimated Time of Completion)</CustomFormLabel>
              {/* Shown to everyone, as TEAM's; changed only with its right (owner 2026-11-22: was the Super Admin's only):
                  without it the box is greyed and its hover says why */}
              <Tooltip label={mayEditEtc ? "" : "The ETC is changed only with its own right"} isDisabled={mayEditEtc || isFormFullyReadOnly} placement="top-start" hasArrow>
              <Box>
              <CustomInput
                type="number"
                placeholder={`Enter ETC in days (1-${maxEtc})`}
                value={orderReceived.etc !== undefined && orderReceived.etc !== null && orderReceived.etc !== "" ? orderReceived.etc : (defaultDaysToDeliver ?? "")}
                onKeyDown={(e) => {
                  if ([".", "e", "E", "+", "-"].includes(e.key)) e.preventDefault();
                }}
                onChange={(e) => {
                  if (!mayEditEtc) return;
                  const val = e.target.value.replace(/[^0-9]/g, "");
                  if (val === "") {
                    setOrderReceived((prev) => ({ ...prev, etc: "" }));
                    if (errors.etc) setErrors((prev) => ({ ...prev, etc: "" }));
                    return;
                  }
                  if (val.length <= String(maxEtc).length) {
                    const num = parseInt(val, 10);
                    setOrderReceived((prev) => ({ ...prev, etc: num }));
                    if (num < 1 || num > maxEtc) {
                      setErrors((prev) => ({ ...prev, etc: `ETC must be between 1 and ${maxEtc}.` }));
                    } else if (errors.etc) {
                      setErrors((prev) => ({ ...prev, etc: "" }));
                    }
                  }
                }}
                min={1}
                max={maxEtc}
                style={{
                  height: "1.5rem",
                  fontSize: "0.75rem",
                  cursor: (isFormFullyReadOnly || !mayEditEtc) ? "not-allowed" : "text",
                  // No background of its own: the theme's filled box (inputs have no border, the fill is the box), as
                  // every other field; a white background made the box invisible on the white form
                }}
                isReadOnly={isFormFullyReadOnly || !mayEditEtc}
                isDisabled={isFormFullyReadOnly || !mayEditEtc}
              />
              </Box>
              </Tooltip>
              {errors.etc && <FormErrorMessage>{errors.etc}</FormErrorMessage>}
              {deliveryDayOf(orderReceived.date, orderReceived.etc) && <Text fontSize="xs" color="fg.subtle" mt={1} data-testid="order-delivery-date">Delivery date {formatDate(deliveryDayOf(orderReceived.date, orderReceived.etc))}</Text>}
            </FormControl> 

            {id && (
              <FormControl>
                {/* The order's own Comment, as TEAM's (kept on it and shown again; a new one is also its history's reason) */}
                <CustomFormLabel>Comment</CustomFormLabel>
                <CustomInput
                  placeholder="Enter comment"
                  as={"textarea"}
                  value={orderReceived.comment || ""}
                  onChange={(e) => {
                    setOrderReceived({
                      ...orderReceived,
                      comment: e.target.value,
                    });
                  }}
                  maxLength={1000}
                  style={{ height: "3rem", fontSize: "0.75rem" }}
                  isReadOnly={isReadOnly}
                />
              </FormControl>
            )}
            {id && (
              <FormControl>
                <CustomFormLabel>Order Status</CustomFormLabel>
                {/* As TEAM's (owner 2026-12-25): chosen here, Pending ↔ Complete, saved with Update Order (Complete makes its SOB;
                    a credit limit or lead time refusal says so, and is answered on the order's page). Dispatched or cancelled:
                    only shown */}
                <CustomSelect
                  value={orderReceived.orderReceivedStatus || ""}
                  onChange={(e) => setOrderReceived({ ...orderReceived, orderReceivedStatus: e.target.value })}
                  isReadOnly={isFormFullyReadOnly || !["pending", "complete", "completed"].includes(String(initialOrderReceived?.orderReceivedStatus || "pending").toLowerCase())}
                  data-testid="order-status-select"
                >
                  <option value="pending">Pending</option>
                  <option value="complete">Complete</option>
                  {/* Fully dispatched ("closed"), or cancelled: shown in the list's words, never as Pending */}
                  {["closed", "cancelled"].includes(String(orderReceived.orderReceivedStatus || "").toLowerCase()) && (
                    <>
                      <option value="closed">Dispatched</option>
                      <option value="cancelled">Cancelled</option>
                    </>
                  )}
                </CustomSelect>
              </FormControl>
            )}
            {id && (
              <CreatedInfoFields
                createdAt={orderReceived.createdAt}
                createdBy={orderReceived.createdBy}
                colSpan={2}
              />
            )}
          </SimpleGrid>
        </SectionLayout>
        {/* <Text mt={2}>Remaining Quantity: {remainingQty}</Text> */}
        {orderReceived.isBatchRequired === "true" && orderReceived?.batches?.length > 0 && (
          <HStack mt={1} mb={1} spacing={3} alignItems="center">
            <Text
              p={1}
              fontSize="sm"
              fontWeight="bold"
              borderRadius="md"
              display="inline-block"
              color={
                rawRemainingQty === 0
                  ? "green.500"
                  : rawRemainingQty < 0
                    ? "red.500"
                    : "blue.500"
              }
              bg={
                rawRemainingQty === 0
                  ? "green.50"
                  : rawRemainingQty < 0
                    ? "red.50"
                    : "blue.50"
              }
            >
              Remaining Quantity: {displayRemainingQty.toLocaleString("en-IN")}
            </Text>
            {rawRemainingQty > 0 && usedQty > 0 && (
              <Text fontSize="sm" color="red.500">Add remaining qty to batches.</Text>
            )}
            {rawRemainingQty < 0 && (
              <Text fontSize="sm" color="red.500">Batch quantity is more than total quantity. Please reduce batch qty.</Text>
            )}
          </HStack>
        )}

        {orderReceived.isBatchRequired === "true" && orderReceived?.batches?.length > 0 && (
          <Box maxH={isQuantityFieldReadOnly ? "160px" : undefined} overflowY={isQuantityFieldReadOnly ? "auto" : undefined} sx={isQuantityFieldReadOnly ? { scrollbarWidth: "thin" } : {}}>
            <Table size={"sm"} borderRadius="md" overflowX={"scroll"}>
              <Thead>
                <Tr>
                  {/* <Th border="1px solid #4C585B">Sr.</Th> */}
                  <Th border="1px solid #4C585B">Batch No</Th>
                  <Th border="1px solid #4C585B">Qty</Th>
                  <Th border="1px solid #4C585B">Mfg Date</Th>
                  <Th border="1px solid #4C585B">Exp Date</Th>
                </Tr>
              </Thead>
              <Tbody>
                {orderReceived?.batches?.map((batch, index) => (
                  <Tr key={index}>
                    {/* <Td border="1px solid #4C585B">{index + 1}</Td> */}
                    {/* Product Selection Column Removed */}
                    <Td border="1px solid #4C585B">
                      <CustomInput
                        placeholder="Enter Batches name"
                        value={batch.batchName || ""}
                        readOnly={isQuantityFieldReadOnly}
                        onChange={(e) => {
                          const val = e.target.value;
                          const newBatches = [...orderReceived.batches];
                          newBatches[index].batchName = val;
                          setOrderReceived({ ...orderReceived, batches: newBatches });
                          validateBatchField(index, "batchName", val, newBatches);
                        }}
                        onBlur={(e) => {
                          validateBatchField(index, "batchName", e.target.value, orderReceived.batches);
                        }}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: isQuantityFieldReadOnly ? "#f9f9f9" : "transparent",
                          cursor: isQuantityFieldReadOnly ? "not-allowed" : "text",
                        }}
                      />
                      {errors.batchErrors?.[index]?.batchName && (
                        <Text fontSize="xs" color="red.500">
                          {errors.batchErrors[index].batchName}
                        </Text>
                      )}
                    </Td>

                    <Td border="1px solid #4C585B">
                      <CustomInput
                        placeholder="Enter qty"
                        type="number"
                        value={batch.qty || ""}
                        readOnly={isQuantityFieldReadOnly}
                        onChange={(e) => {
                          const val = e.target.value;
                          const newBatches = [...orderReceived.batches];
                          newBatches[index].qty = val;
                          setOrderReceived({ ...orderReceived, batches: newBatches });
                          validateBatchField(index, "qty", val, newBatches);
                        }}
                        style={{
                          height: "1.5rem",
                          fontSize: "0.75rem",
                          backgroundColor: isQuantityFieldReadOnly ? "#f9f9f9" : "transparent",
                          cursor: isQuantityFieldReadOnly ? "not-allowed" : "text",
                        }}
                      />

                      {errors.batchErrors?.[index]?.qty &&
                        errors.batchErrors[index].qty !== "" && (
                          <Text fontSize="xs" color="red.500">
                            {errors.batchErrors[index].qty}
                          </Text>
                        )}
                    </Td>
                    <Td border="1px solid #4C585B">
                      <CustomMonthYearMask
                        value={batch.mfgDate || ""}
                        onChange={(val) => {
                          const newBatches = [...orderReceived.batches];
                          newBatches[index].mfgDate = val;
                          setOrderReceived({ ...orderReceived, batches: newBatches });
                          validateBatchField(index, "mfgDate", val, newBatches);
                          if (newBatches[index].expDate) {
                            validateBatchField(index, "expDate", newBatches[index].expDate, newBatches);
                          }
                        }}
                        type="mfg"
                        error={errors.batchErrors?.[index]?.mfgDate}
                        isReadOnly={isQuantityFieldReadOnly}
                      />
                    </Td>
                    <Td border="1px solid #4C585B">
                      <CustomMonthYearMask
                        value={batch.expDate || ""}
                        onChange={(val) => {
                          const newBatches = [...orderReceived.batches];
                          newBatches[index].expDate = val;
                          setOrderReceived({ ...orderReceived, batches: newBatches });
                          validateBatchField(index, "expDate", val, newBatches);
                        }}
                        type="exp"
                        compareDate={batch.mfgDate}
                        error={errors.batchErrors?.[index]?.expDate}
                        isReadOnly={isQuantityFieldReadOnly}
                      />
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </Box>
        )}

        <ButtonsLayout>
          {isFormFullyReadOnly ? (
            <CustomButton
              designType={3}
              onClick={onClose || (() => navigate(-1))}
              style={{ height: "1.5rem", fontSize: "0.75rem" }}
            >
              Close
            </CustomButton>
          ) : (
            <>
              <CustomButton
                onClick={handleSubmit}
                isLoading={loading}
                isDisabled={id ? !isDirty : false}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                {id ? "Update Order" : "Create Order"}
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={onClose || (() => navigate("/order-received"))}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </>
          )}
        </ButtonsLayout>
        {/* Where it stands in the order flow and what changed on it (were on the order's page, removed 2026-12-25) */}
        {id && !onClose && <OrderTrail id={id} />}
      </FormLayout >
      <ReasonDialog
        isOpen={!!asking} title={asking ? COMPLETE_ASKS[asking.code].title : ""} prompt={asking?.message} colorScheme="blue"
        placeholder={asking ? COMPLETE_ASKS[asking.code].placeholder : ""} confirmLabel="Update Order" closeLabel="Not now"
        onConfirm={answerAsk} onClose={() => setAsking(null)}
      />
      {/* TEAM's small Add New Product popup (2026-12-21 compare): name, category, GSM, client (Add New Client Name), its code */}
      <QuickProductModal
        isOpen={isProductOpen}
        onClose={() => setIsProductOpen(false)}
        finalFocusRef={productsRef}
        defaultClientId={orderReceived.client}
        categories={categories}
        clients={clients}
        onSearchClients={searchClients}
        onBrowseClients={() => browseClients()}
        onClientAdded={(created) => rememberClients(created)}
        onSuccess={(newProduct, selectedClientId) => {
          const productId = normalizeId(newProduct?._id);
          const productName = (newProduct?.productName || "").trim();
          const productCode = (newProduct?.productCode || "").trim();
          const displayLabel = productCode ? `${productCode} - ${productName}` : productName;
          const productCategory = newProduct?.category ? normalizeId(newProduct.category) : "";

          const matchedClient = clients.find((c) => String(c._id) === String(selectedClientId));
          const clientName = matchedClient?.clientName || newProduct?.client?.clientName || "";
          // A client added inside the product popup is read by id once it is the order's (the effect above)

          if (!productId || !productName) return;

          rememberProducts({ ...newProduct, _id: productId, productName, productCode });

          setIsCategoryDisabled(true);
          setIsClientDisabled(true);
          setIsGsmDisabled(Boolean(newProduct?.gsm));
          setOrderReceived((prev) => {
            return {
              ...prev,
              products: [productId],
              productsLabels: [displayLabel],
              product: productId,
              productLabel: displayLabel,
              ...(productCategory ? { category: productCategory } : {}),
              ...(newProduct?.gsm ? { gsm: newProduct.gsm } : {}),
              ...(selectedClientId ? { client: selectedClientId, clientLabel: clientName } : {}),
            };
          });

          if (errors.products) setErrors((prev) => ({ ...prev, products: "" }));
          if (productCategory && errors.category) setErrors((prev) => ({ ...prev, category: "" }));
          if (newProduct?.gsm && errors.gsm) setErrors((prev) => ({ ...prev, gsm: "" }));
          if (selectedClientId && errors.client) setErrors((prev) => ({ ...prev, client: "" }));

          setIsProductOpen(false);
          setTimeout(() => productsRef.current?.focus(), 100);
        }}
      />

      <ClientFormModal
        isOpen={isClientOpen}
        onClose={() => setIsClientOpen(false)}
        finalFocusRef={clientsRef}
        onSuccess={async (createdClient) => {
          if (createdClient && createdClient._id) {
            rememberClients(createdClient);
            setOrderReceived((prev) => ({
              ...prev,
              client: createdClient._id,
              clientLabel: createdClient.clientName || prev.clientLabel || "",
              // Reset delivery fields when client changes
              deliveryAt: "",
              deliveryAtAddress: "",
              consigneeName: "",
              consigneeAddress: "",
              consigneeGst: "",
            }));
            setErrors((prev) => {
              const next = { ...prev };
              delete next.client;
              return next;
            });
          }
          setIsClientOpen(false);
          setTimeout(() => clientsRef.current?.focus(), 100);
        }}
      />

      <CustomModal
        isOpen={isOrderModeOpen}
        onClose={() => setIsOrderModeOpen(false)}
        onSubmit={async (name) => {
          try {
            const response = await orderModeService.create({
              name,
              status: 1,
            });

            if (response.status === true) {
              const newOrderMode = response.data.data;
              setAddedOrderModes((prev) => [...prev, newOrderMode]);
              setIsOrderModeOpen(false);
            }
          } catch (error) {
            showError("Order mode not added", error?.response?.data?.message || error?.message || "Please try again");
          }
        }}
        modelName="Order Mode"
        textLabel="Order Mode"
        placeHolder="Enter Order Mode"
      />


      <ConsigneeModal
        isOpen={isConsigneeModalOpen}
        onClose={() => {
          setIsConsigneeModalOpen(false);
        }}
        finalFocusRef={deliveryAtRef}
        onConfirm={(data) => {
          setOrderReceived((prev) => ({
            ...prev,
            ...data,
            deliveryAtAddress: data.consigneeAddress || "",
          }));
        }}
        initialData={{
          consigneeName: orderReceived.consigneeName,
          consigneeAddress: orderReceived.consigneeAddress,
          consigneeGst: orderReceived.consigneeGst,
        }}
      />

      <Modal isOpen={isBatchModeModalOpen} onClose={() => {
        setIsBatchModeModalOpen(false);
        setOrderReceived((prev) => ({ ...prev, isBatchRequired: "false", batchCreationMode: "auto" })); // revert if cancelled
      }} isCentered size="sm" closeOnOverlayClick={false}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Select Batch Creation Mode</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={6}>
            <RadioGroup onChange={setTempBatchMode} value={tempBatchMode}>
              <Stack direction="column" spacing={4}>
                <Radio value="auto">Auto</Radio>
                <Radio value="manual">Manual</Radio>
              </Stack>
            </RadioGroup>
            <ButtonsLayout mt={6}>
              <CustomButton
                size="sm"
                onClick={() => {
                  setOrderReceived(prev => ({ ...prev, batchCreationMode: tempBatchMode }));
                  setIsBatchModeModalOpen(false);
                  setIsBatchModalOpen(true);
                }}
                style={{ height: "1.8rem", fontSize: "0.80rem", padding: "0 1.5rem" }}
              >
                Continue
              </CustomButton>
            </ButtonsLayout>
          </ModalBody>
        </ModalContent>
      </Modal>

      <BatchModal
        isOpen={isBatchModalOpen}
        finalFocusRef={orderReceived.isBatchRequired === "true" ? batchYesRadioRef : batchNoRadioRef}
        onClose={() => {
          setIsBatchModalOpen(false);
          setOrderReceived((prev) => {
            if (!prev.batches || prev.batches.length === 0) {
              return {
                ...prev,
                isBatchRequired: "false",
              };
            }
            return prev;
          });
        }}
        onConfirm={(data) => {
          setOrderReceived((prev) => ({
            ...prev,
            batches: data.batches,
            noOfBatches: data.noOfBatches,
          }));
          // Clear batch errors once confirmed
          if (errors.noOfBatches || errors.batchErrors) {
            setErrors((prev) => {
              const { noOfBatches: _count, batchErrors: _rows, ...rest } = prev;
              return rest;
            });
          }
        }}
        initialNoOfBatches={orderReceived.noOfBatches}
        initialBaseName={orderReceived.batches?.[0]?.batchName || ""}
        initialMfgDate={orderReceived.batches?.[0]?.mfgDate || ""}
        initialExpDate={orderReceived.batches?.[0]?.expDate || ""}
        initialDuration={(() => {
          const batch = orderReceived.batches?.[0];
          if (!batch) return "";
          if (batch.duration) return String(batch.duration);
          // Fallback: compute from mfgDate and expDate (both in "MM/YYYY" format)
          const mfgStr = batch.mfgDate || "";
          const expStr = batch.expDate || "";
          if (mfgStr && expStr && /^\d{2}\/\d{4}$/.test(mfgStr) && /^\d{2}\/\d{4}$/.test(expStr)) {
            const [mfgM, mfgY] = mfgStr.split("/").map(Number);
            const [expM, expY] = expStr.split("/").map(Number);
            const diff = (expY - mfgY) * 12 + (expM - mfgM) + 1;
            if (validityChoices.includes(String(diff))) return String(diff);
          }
          return "";
        })()}
        totalQuantity={orderReceived.totalQuantity}
        isManualMode={orderReceived.batchCreationMode === "manual"}
        existingBatches={orderReceived.batches}
      />

      {/* Confirmation Modal for Disabling Batches */}
      <Modal isOpen={isBatchDisableConfirmOpen} onClose={() => setIsBatchDisableConfirmOpen(false)} isCentered size="sm" closeOnOverlayClick={false}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="md">Confirm Action</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={6}>
            <Text fontSize="sm">
              This action will delete all batch data. Are you sure you want to continue?
            </Text>
            <ButtonsLayout mt={6}>
              <CustomButton
                size="sm"
                colorScheme="red"
                onClick={() => {
                  setOrderReceived((prev) => ({
                    ...prev,
                    isBatchRequired: "false",
                    noOfBatches: 0,
                    batches: [],
                  }));
                  setErrors((prev) => {
                    const { noOfBatches: _count, batchErrors: _rows, ...rest } = prev;
                    return rest;
                  });
                  setIsBatchDisableConfirmOpen(false);
                }}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Yes, Clear Data
              </CustomButton>
              <CustomButton
                size="sm"
                variant="outline"
                onClick={() => setIsBatchDisableConfirmOpen(false)}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </ButtonsLayout>
          </ModalBody>
        </ModalContent>
      </Modal>

      {/* Factory Selection Modal */}
      <Modal
        isOpen={isFactoryModalOpen}
        onClose={() => {
          setOrderReceived((prev) => ({
            ...prev,
            deliveryAt: prevDeliveryAtRef.current || prev.deliveryAt,
            deliveryAtAddress: prevDeliveryAtAddressRef.current || prev.deliveryAtAddress,
          }));
          setIsFactoryModalOpen(false);
        }}
        finalFocusRef={deliveryAtRef}
        isCentered
        size="md"
        closeOnOverlayClick={false}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="1rem">Select Factory Location</ModalHeader>
          <ModalCloseButton />
          <ModalBody pb={4}>
            <Text fontSize="0.7rem" mb={3} color="gray.600">
              This client has multiple factory addresses. Please select the delivery location:
            </Text>
            <RadioGroup
              value={selectedFactoryOption}
              onChange={setSelectedFactoryOption}
            >
              <VStack align="stretch" spacing={2}>
                {/* Main Factory */}
                <Box
                  p={2}
                  borderWidth="1px"
                  borderRadius="md"
                  borderColor={selectedFactoryOption === "main" ? "blue.500" : "gray.200"}
                  bg={selectedFactoryOption === "main" ? "blue.50" : "white"}
                  cursor="pointer"
                  onClick={() => setSelectedFactoryOption("main")}
                  _focusWithin={{ outline: "2px solid", outlineColor: "blue.500", outlineOffset: "2px" }}
                >
                  <Radio value="main" colorScheme="blue" size="sm">
                    <Text fontWeight="bold" fontSize="0.75rem">Main Factory</Text>
                  </Radio>
                  <Text fontSize="0.7rem" color="gray.600" ml={6} mt={1}>
                    {selectedDeliveryAtAddress?.factoryAddress || "No address available"}
                  </Text>
                </Box>

                {/* Additional Factory Units */}
                {selectedDeliveryAtAddress?.factoryUnits?.map((unit, index) => (
                  <Box
                    key={index}
                    p={2}
                    borderWidth="1px"
                    borderRadius="md"
                    borderColor={selectedFactoryOption === `unit_${index}` ? "blue.500" : "gray.200"}
                    bg={selectedFactoryOption === `unit_${index}` ? "blue.50" : "white"}
                    cursor="pointer"
                    onClick={() => setSelectedFactoryOption(`unit_${index}`)}
                    _focusWithin={{ outline: "2px solid", outlineColor: "blue.500", outlineOffset: "2px" }}
                  >
                    <Radio value={`unit_${index}`} colorScheme="blue" size="sm">
                      <Text fontWeight="bold" fontSize="0.75rem">
                        {unit.unitName || `Factory Unit ${index + 1}`}
                      </Text>
                    </Radio>
                    <Text fontSize="0.7rem" color="gray.600" ml={6} mt={1}>
                      {unit.address || "No address available"}
                      {unit.city?.name && `, ${unit.city.name}`}
                      {unit.state?.name && `, ${unit.state.name}`}
                      {unit.pincode && ` - ${unit.pincode}`}
                    </Text>
                  </Box>
                ))}
              </VStack>
            </RadioGroup>

          </ModalBody>

          <ModalFooter>
            <Button
              variant="ghost"
              mr={3}
              onClick={() => {
                setOrderReceived((prev) => ({
                  ...prev,
                  deliveryAt: prevDeliveryAtRef.current || prev.deliveryAt,
                  deliveryAtAddress: prevDeliveryAtAddressRef.current || prev.deliveryAtAddress,
                }));
                setIsFactoryModalOpen(false);
              }}
              size="sm"
              tabIndex={0}
            >
              Cancel
            </Button>
            <Button
              colorScheme="blue"
              onClick={() => {
                let address = "";
                let factoryName = "";
                if (selectedFactoryOption === "main") {
                  address = selectedDeliveryAtAddress?.factoryAddress || "";
                  factoryName = "Main Factory";
                } else {
                  // Extract unit index from "unit_0", "unit_1", etc.
                  const unitIndex = parseInt(selectedFactoryOption.split("_")[1], 10);
                  const unit = selectedDeliveryAtAddress?.factoryUnits?.[unitIndex];
                  if (unit) {
                    // Build full address string
                    const addressParts = [
                      unit.address,
                      unit.city?.name,
                      unit.state?.name,
                      unit.pincode,
                    ].filter(Boolean);
                    address = addressParts.join(", ");
                    factoryName = unit.unitName || `Factory Unit ${unitIndex + 1}`;
                  }
                }
                setOrderReceived((prev) => ({
                  ...prev,
                  deliveryAtAddress: address,
                }));
                setSelectedFactoryName(factoryName);
                setIsFactoryModalOpen(false);
              }}
              size="sm"
              tabIndex={0}
            >
              Confirm
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}

/** The order's flow (Customer PO → Order → SOB → ArtWork → Job Sheet …) and its history, under its form */
function OrderTrail({ id }) {
  const { trail } = useDocTrail(id);
  if (!trail) return null;
  return (
    <Box mt={4} data-testid="order-trail">
      <FlowPath trail={trail} current="OR" />
      <Text fontSize="sm" fontWeight="600" mt={3} mb={1}>History</Text>
      <ChangeHistory trail={trail} />
    </Box>
  );
}
