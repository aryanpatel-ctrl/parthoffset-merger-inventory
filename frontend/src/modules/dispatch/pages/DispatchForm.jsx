import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { getToday } from "../../../utils/dateUtils";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import { useMasterData } from "../../../Admin/context/MasterDataContext";
import apiClient from "../../../api/client";
import {
  Box,
  Flex,
  HStack,
  VStack,
  Text,
  FormControl,
  FormErrorMessage,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  TableContainer,
  IconButton,
  Badge,
  Divider,
  Spinner,
  Button,
} from "@chakra-ui/react";
import {
  FiTrash2,
  FiMaximize2,
  FiUploadCloud,
  FiFileText,
  FiTruck,
  FiChevronLeft,
  FiChevronRight,
  FiRefreshCw,
} from "react-icons/fi";
import { MdRotate90DegreesCw } from "react-icons/md";
import FormLayout from "../../../Admin/layouts/FormLayout";
import SectionLayout from "../../../Admin/layouts/SectionLayout";
import ButtonsLayout from "../../../Admin/layouts/ButtonsLayout";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomSelect from "../../../shared/components/forms/CustomSelect";
import CustomButton from "../../../shared/components/forms/CustomButton";
import {
  parseChallanPdfFile,
  enrichLinesWithErpData,
  extractProductSearchKeywords,
  computeClientSimilarity,
  compareProductNames,
  extractPackagingType,
  hasIncompatiblePackagingTypes,
  isBatchNameMatch,
  extractSizeTokens,
  isWordMatch,
  extractDistinctBrandTokens,
  areBrandTokensMatching,
  extractPaperFormatTokens,
  buildGenericTokenSet,
  getBatchQty,
  resolveSobBatch,
  setErpVocabulary,
  setMasterVocabulary,
  resolveErpClientName,
} from "../utils/pdfChallanParser";
import {
  salesOrderBookingService,
  dispatchService,
  jobSheetService,
  orderReceivedService,
  clientService,
} from "../../../api/services";

/* -------------------------------------------------------------------------- */
/*  Config & small pure helpers                                               */
/*  Everything below can be changed from .env (VITE_*) without touching code. */
/* -------------------------------------------------------------------------- */

const envNum = (value, fallback) => {
  const n = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(n) ? n : fallback;
};

const MAX_FILES = envNum(import.meta.env?.VITE_DISPATCH_MAX_FILES, 5);

// An SOB is only linked AUTOMATICALLY when THIS challan's dispatch quantity does not exceed the
// SOB (or batch) ordered quantity by more than this fraction (0.1 = 10% extra is tolerated).
// Earlier dispatches do not reject an SOB; they only show up as Prev Disp / Completed (Extra).
// Dispatching LESS than ordered (partial dispatch) is always fine for EXACT name matches.
// Manual picks are never blocked.
const QTY_OVERRUN_TOLERANCE = envNum(import.meta.env?.VITE_QTY_OVERRUN_TOLERANCE, 0.1);

// For NON-exact name matches the dispatch quantity must also not be far BELOW the ordered quantity.
// 0.1 = within 10%. Set VITE_WEAK_MATCH_QTY_TOLERANCE=1 to switch this check off.
const WEAK_MATCH_QTY_TOLERANCE = envNum(import.meta.env?.VITE_WEAK_MATCH_QTY_TOLERANCE, 0.1);

// Unit of measure used when the challan does not state one
const DEFAULT_UOM = import.meta.env?.VITE_DEFAULT_UOM || "Pcs";

// Paging for "load everything" requests (so nothing is lost when the ERP grows)
const PAGE_SIZE = envNum(import.meta.env?.VITE_PAGE_SIZE, 1000);
const MAX_PAGES = envNum(import.meta.env?.VITE_MAX_PAGES, 30);

const unwrapDocs = (res) => {
  const cands = [
    res?.data?.data?.docs,
    res?.data?.docs,
    res?.data?.data?.data,
    res?.data?.data,
    res?.data,
    res?.docs,
  ];
  for (const c of cands) if (Array.isArray(c)) return c;
  return [];
};

/**
 * Loads ALL records of a service, page by page, instead of one request with a fixed limit.
 * Stops when a page is empty, when the API ignores "page" (same first record again) or
 * when MAX_PAGES is reached. Never throws: a failed request just ends the loop.
 */
const fetchAllPages = async (service, params = {}) => {
  const all = [];
  const seen = new Set();
  let prevFirst = null;

  for (let page = 1; page <= MAX_PAGES; page++) {
    let docs = [];
    try {
      docs = unwrapDocs(await service.getAll({ ...params, limit: PAGE_SIZE, page }));
    } catch {
      break;
    }
    if (docs.length === 0) break;

    const first = docs[0]?._id || docs[0]?.sobNo || docs[0]?.challanNo || null;
    if (page > 1 && first && first === prevFirst) break; // API ignores "page"
    prevFirst = first;

    let added = 0;
    docs.forEach((d) => {
      const k = d?._id || d?.sobNo || d?.challanNo;
      if (k) {
        if (seen.has(String(k))) return;
        seen.add(String(k));
      }
      all.push(d);
      added++;
    });
    if (added === 0) break;
  }
  return all;
};

// Registered client names from the ERP (unique)
const clientNamesOf = (docs) =>
  Array.from(new Set((docs || []).map((c) => String(c?.clientName || c?.name || "").trim()).filter(Boolean)));

const cleanKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

const splitPoTokens = (raw) =>
  String(raw || "")
    .split(/[,;\/\s]+/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p));

const sobProductNameOf = (sob) =>
  sob?.product?.productName ||
  sob?.productName ||
  (Array.isArray(sob?.products)
    ? sob.products.map((p) => p?.productName).filter(Boolean).join(" ")
    : "") ||
  "";

const sobClientNameOf = (sob) =>
  sob?.client?.clientName || sob?.clientName || (typeof sob?.client === "string" ? sob.client : "") || "";

// Only batches that really have a name count as batches
const namedBatchesOf = (sob) =>
  (Array.isArray(sob?.batches) ? sob.batches : []).filter((b) => b && b.batchName);

// Tolerant SOB lookup: exact match first, then "same after removing spaces / dashes / case"
const findSobIn = (list, sobNo) => {
  if (!sobNo || sobNo === "-") return undefined;
  const arr = list || [];
  const exact = arr.find((s) => s.sobNo === sobNo);
  if (exact) return exact;
  const key = cleanKey(sobNo);
  return key ? arr.find((s) => cleanKey(s.sobNo) === key) : undefined;
};

// ONE rule for "is this SOB the same product as the challan line".
// The parser's compareProductNames checks size (25gm/100gm), PACK (10x1x10 vs 1x10),
// paper format (A/16), packaging type (box/insert/label), the significant words learned
// from the ERP, and brand words together.
const isSobNameCompatible = (lineName, sobName, client = "", generic = null) =>
  compareProductNames(lineName, sobName, client, generic).compatible;

// When several SOBs are compatible, prefer the ones whose product name is EXACTLY the same
// ("Fevimax 10x1x10" beats "Fevimax LP 10x1x10"). Returns the list unchanged if none is exact.
const preferExact = (list, lineName, client, generic) => {
  if (!list || list.length < 2) return list || [];
  const exact = list.filter(
    (s) => compareProductNames(lineName, sobProductNameOf(s), client, generic).exact
  );
  return exact.length > 0 ? exact : list;
};

// Among several equally good SOBs, the one whose ordered quantity (its matching batch, or its
// total / batch quantities) is closest to what this challan line dispatches.
// Returns null when there is no quantity information or when two SOBs are equally close.
const pickClosestByQty = (list, l) => {
  const disp = Number(l.dispatchQty) || 0;
  if (!list || list.length < 2 || disp <= 0) return null;
  const scored = list
    .map((sob) => {
      const batches = namedBatchesOf(sob);
      const mb = l.batchNo ? resolveSobBatch(batches, l.batchNo) : null;
      const qtys = (
        mb ? [getBatchQty(mb)] : [Number(sob.totalQuantity) || 0, ...batches.map(getBatchQty)]
      ).filter((q) => q > 0);
      if (qtys.length === 0) return { sob, diff: Infinity };
      return { sob, diff: Math.min(...qtys.map((q) => Math.abs(q - disp) / Math.max(q, disp))) };
    })
    .sort((a, b) => a.diff - b.diff);
  if (!Number.isFinite(scored[0].diff)) return null;
  if (scored[1].diff === scored[0].diff) return null;
  return scored[0].sob;
};

const computeBalance = (ordered, already, dispatchQty) => {
  const ord = Number(ordered) || 0;
  const total = (Number(already) || 0) + (Number(dispatchQty) || 0);
  const isOverrun = ord > 0 && total > ord;
  const balance = isOverrun ? total - ord : Math.max(0, ord - total);
  return { balance, isOverrun };
};

const lineStatusOf = (ordered, already, dispatchQty) => {
  const ord = Number(ordered) || 0;
  const alr = Number(already) || 0;
  const disp = Number(dispatchQty) || 0;
  // Nothing ordered / no matching SOB batch yet: it must not be reported as "Completed"
  if (ord <= 0) return "Open";
  const total = alr + disp;
  if (total > ord) return "Completed (Extra)";
  if (total === ord && (disp > 0 || alr > 0)) return "Completed";
  const bal = Math.max(0, ord - total);
  if (disp > 0 && bal > 0) return "Partial";
  return "Open";
};

// Parses dates in ISO, UTC and DD/MM/YYYY formats
const parseFlexibleDate = (val) => {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  const s = String(val).trim();
  const dmy = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
  if (dmy) return new Date(parseInt(dmy[3], 10), parseInt(dmy[2], 10) - 1, parseInt(dmy[1], 10));
  const ymd = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
  if (ymd) return new Date(parseInt(ymd[1], 10), parseInt(ymd[2], 10) - 1, parseInt(ymd[3], 10));
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
};

// Default empty structure for any challan
const createEmptyFileData = () => ({
  headerData: {
    challanNo: "",
    challanDate: getToday(),
    dispatchType: "",
    client: "",
    poNo: "",
    shipToAddress: "",
    transporter: "",
    lrDocketNo: "",
    vehicleNo: "",
    eWayBillNo: "",
  },
  lines: [],
  boxesCount: 0,
  grossWeight: 0,
  declaredTotalQty: 0,
  parseWarnings: [],
});

// A line with every SOB-derived number removed
const clearSobLink = (l) => ({
  ...l,
  sobLine: "",
  sobProductName: "",
  jobCardNo: "",
  ordered: 0,
  balance: 0,
  alreadyDisp: 0,
  batchWarning: "",
  source: "From Challan",
  isAutoMatched: false,
});

// A field to check against the challan: orange, its reason on hover
const ORANGE = { borderRadius: "md", boxShadow: "0 0 0 2px #F6AD55" };

export default function DispatchForm() {
  // Owner 2026-11-21: the challan reader leaves the masters' category and finish names out of brand matching
  const { get: masterGet } = useMasterData();
  useEffect(() => {
    setMasterVocabulary(["categories", "coatings", "laminations", "pestings", "bindings"].flatMap((k) => (masterGet(k) || []).map((x) => x?.name || x?.categoryName)));
  }, [masterGet]);
  // The orders offered: those booked from the company's go-live day (setting dispatch.orders_from_date); none set: every order
  const { data: formSettings, isLoading: settingsLoading } = useQuery({
    queryKey: ["order-form-settings"],
    queryFn: async ({ signal }) => (await apiClient.get("/inventory/settings/order-form", { signal }))?.data ?? null,
    staleTime: 10 * 60 * 1000,
    meta: { silent: true },
  });
  const ordersFrom = formSettings?.dispatchOrdersFrom ?? null;
  const CUTOFF_MS = useMemo(() => parseFlexibleDate(ordersFrom)?.getTime() ?? null, [ordersFrom]);
  const navigate = useNavigate();
  const toast = useToast();
  const fileInputRef = useRef(null);

  // Parsing / matching state
  const [isParsing, setIsParsing] = useState(false);
  const [parsingProgress, setParsingProgress] = useState("");
  const [isRematching, setIsRematching] = useState(false);

  // SOBs and dispatches from the ERP
  const [availableSobs, setAvailableSobs] = useState([]);
  const [isLoadingSobs, setIsLoadingSobs] = useState(false);
  const [existingDispatches, setExistingDispatches] = useState([]);

  const orDateMapRef = useRef(new Map());
  const erpClientNamesRef = useRef([]); // registered ERP client names

  // Draft files and their data
  const [draftFiles, setDraftFiles] = useState([]);
  const [selectedFileId, setSelectedFileId] = useState(null);
  const [fileDataMap, setFileDataMap] = useState({});
  const [manualData, setManualData] = useState(createEmptyFileData());
  const [errors, setErrors] = useState({});
  const [isSaving, setIsSaving] = useState(false);
  const [previewRotation, setPreviewRotation] = useState(0);

  // Refs that always hold the latest state (used inside async handlers)
  const availableSobsRef = useRef([]);
  const existingDispatchesRef = useRef([]);
  const draftFilesRef = useRef([]);
  const fileDataMapRef = useRef({});
  const manualDataRef = useRef(manualData);
  const resolvedKeyRef = useRef({}); // fileId -> "client|po" last matched against the ERP

  // Challan number whose own saved copy (if any) must not count as "previous dispatch"
  const resolveChallanRef = useRef(""); // set while a challan is being matched
  const activeChallanRef = useRef(""); // challan shown in the form

  availableSobsRef.current = availableSobs;
  existingDispatchesRef.current = existingDispatches;
  draftFilesRef.current = draftFiles;
  fileDataMapRef.current = fileDataMap;
  manualDataRef.current = manualData;

  // Generic words learned from the ERP (packaging vocabulary shared by many clients)
  const genericTokens = useMemo(() => buildGenericTokenSet(availableSobs), [availableSobs]);
  const genericTokensRef = useRef(genericTokens);
  genericTokensRef.current = genericTokens;

  // Teach the matcher which words distinguish products in YOUR ERP (kept in sync with the SOB list)
  useEffect(() => {
    setErpVocabulary(availableSobs);
  }, [availableSobs]);

  // Release the PDF preview URLs when the page is closed
  useEffect(() => {
    return () => {
      draftFilesRef.current.forEach((f) => {
        if (f?.url) URL.revokeObjectURL(f.url);
      });
    };
  }, []);

  // A new file starts un-rotated
  useEffect(() => {
    setPreviewRotation(0);
  }, [selectedFileId]);

  /* ------------------------------------------------------------------------ */
  /*  SOB date range (configurable; no hard-coded SOB / OR numbers any more)  */
  /* ------------------------------------------------------------------------ */
  const isSobInRange = useCallback((sob) => {
    if (!sob) return false;
    if (!CUTOFF_MS) return true;

    const orderNo = sob.orderNo || sob.orderReceivedId?.orderNo || "";
    const cleanOrderNo = orderNo ? String(orderNo).trim().toUpperCase() : "";
    const cleanSobNo = sob.sobNo ? String(sob.sobNo).trim().toUpperCase() : "";
    const orId =
      (typeof sob.orderReceivedId === "object" ? sob.orderReceivedId?._id : sob.orderReceivedId) ||
      (typeof sob.orderReceived === "object" ? sob.orderReceived?._id : sob.orderReceived);

    const rawDate =
      sob.date ||
      sob.bookingDate ||
      sob.orderDate ||
      (cleanSobNo && orDateMapRef.current.get(cleanSobNo)) ||
      (cleanOrderNo && orDateMapRef.current.get(cleanOrderNo)) ||
      (orId && orDateMapRef.current.get(String(orId))) ||
      sob.orderReceivedId?.date ||
      sob.orderReceived?.date;

    // Unknown date: show it instead of silently hiding it
    if (!rawDate) return true;
    const parsed = parseFlexibleDate(rawDate);
    if (!parsed) return true;
    return parsed.getTime() >= CUTOFF_MS;
  }, [CUTOFF_MS]);

  // Initial load (paged, so no record is lost when the lists grow beyond one request)
  useEffect(() => {
    if (settingsLoading) return undefined;
    let isMounted = true;
    const load = async () => {
      setIsLoadingSobs(true);
      try {
        const [sobDocs, dispDocs, orDocs, clientDocs] = await Promise.all([
          fetchAllPages(salesOrderBookingService),
          fetchAllPages(dispatchService),
          CUTOFF_MS ? fetchAllPages(orderReceivedService) : Promise.resolve([]),
          fetchAllPages(clientService),
        ]);
        erpClientNamesRef.current = clientNamesOf(clientDocs);

        orDateMapRef.current.clear();
        orDocs.forEach((item) => {
          const raw = item.date || item.orderDate;
          if (item._id && raw) orDateMapRef.current.set(String(item._id), raw);
          if (item.orderNo && raw) orDateMapRef.current.set(String(item.orderNo).trim().toUpperCase(), raw);
          if (item.sobNo && raw) orDateMapRef.current.set(String(item.sobNo).trim().toUpperCase(), raw);
        });

        if (isMounted) {
          setAvailableSobs(sobDocs.filter(isSobInRange));
          setExistingDispatches(dispDocs);
        }
      } catch (err) {
        console.warn("Could not fetch available SOBs/dispatches:", err);
      } finally {
        if (isMounted) setIsLoadingSobs(false);
      }
    };
    load();
    return () => {
      isMounted = false;
    };
  }, [isSobInRange, CUTOFF_MS, settingsLoading]);

  /* ------------------------------------------------------------------------ */
  /*  Previously dispatched quantity (database + earlier challans in session) */
  /* ------------------------------------------------------------------------ */
  const getPreviouslyDispatchedQty = useCallback(
    (sobNo, batchNo, excludeChallanNo = null, sessionLines = []) => {
      if (!sobNo) return 0;
      const cleanSob = String(sobNo).trim().toLowerCase();
      const cleanBatch = batchNo && String(batchNo).trim() !== "-" ? String(batchNo).trim() : "";
      const batchOk = (lineBatch) => {
        if (!cleanBatch) return true; // no batch given: count the whole SOB
        // A line kept with no batch is of an order not in batches: all of it went for this SOB (2026-11-26)
        if (!lineBatch) return true;
        return (
          isBatchNameMatch(lineBatch, cleanBatch) ||
          String(lineBatch).trim().toLowerCase() === cleanBatch.toLowerCase()
        );
      };

      // The same challan already saved in the ERP is not a "previous" dispatch of itself
      const skipNo = String(excludeChallanNo || resolveChallanRef.current || activeChallanRef.current || "")
        .trim()
        .toLowerCase();

      let total = 0;
      existingDispatchesRef.current.forEach((disp) => {
        if (skipNo && (disp.challanNo || "").trim().toLowerCase() === skipNo) {
          return;
        }
        (disp.lines || []).forEach((line) => {
          if ((line.sobNo || "").trim().toLowerCase() !== cleanSob) return;
          if (batchOk(line.batchNo)) total += Number(line.dispatchQty) || 0;
        });
      });

      (sessionLines || []).forEach((line) => {
        if (String(line.sobLine || "").trim().toLowerCase() !== cleanSob) return;
        if (batchOk(line.batchNo)) total += Number(line.dispatchQty) || 0;
      });

      return total;
    },
    []
  );

  // Lines of the challans uploaded BEFORE this one (they count as "previous dispatch")
  const getSessionLinesBefore = useCallback((fileId) => {
    if (!fileId) return [];
    const order = draftFilesRef.current.map((f) => f.id);
    const idx = order.indexOf(fileId);
    if (idx <= 0) return [];
    return order.slice(0, idx).flatMap((id) => fileDataMapRef.current[id]?.lines || []);
  }, []);

  // Does this line's dispatch quantity fit the SOB (or its matching batch)?
  // It must be within +/- QTY_OVERRUN_TOLERANCE (10%) of the ordered quantity, for exact and
  // non-exact name matches alike. Otherwise the SOB is NOT linked automatically; it stays in the
  // dropdown and the user can still pick it manually.
  const qtyFitsSob = useCallback(
    (l, sob, sessionLines, ctx = {}) => {
      const disp = Number(l.dispatchQty) || 0;
      if (!sob || disp <= 0) return { ok: true };

      const batches = namedBatchesOf(sob);
      const mb = resolveSobBatch(batches, l.batchNo);
      const usable = (
        mb ? [getBatchQty(mb)] : [Number(sob.totalQuantity) || 0, ...batches.map(getBatchQty)]
      ).filter((q) => q > 0);

      if (usable.length === 0) return { ok: true, ordered: 0 }; // nothing to compare with

      // +/- QTY_OVERRUN_TOLERANCE (0.1 = 10%) around the ordered quantity
      const within = (q) => Math.abs(disp - q) <= q * QTY_OVERRUN_TOLERANCE;
      return { ok: usable.some(within), ordered: usable[0] };
    },
    []
  );

  // Part of an order going: fewer pieces than ordered of EXACTLY this product. Its SOB is kept when its PO is on the
  // challan, or when it is the only SOB of that product (a part delivery is often far below the ordered quantity)
  const isPartOf = useCallback(
    (l, sob, sobs, poClean, { client = "", generic = null } = {}) => {
      const disp = Number(l.dispatchQty) || 0;
      const exact = (x) => compareProductNames(l.productName, sobProductNameOf(x), client, generic).exact;
      if (!sob || disp <= 0 || !exact(sob)) return false;
      const mb = resolveSobBatch(namedBatchesOf(sob), l.batchNo);
      const ordered = mb ? getBatchQty(mb) : Number(sob.totalQuantity) || 0;
      if (disp > ordered) return false;
      const sPo = cleanKey(sob.poNo);
      if (sPo && poClean.includes(sPo)) return true;
      return sobs.filter(exact).length === 1;
    },
    []
  );

  /* ------------------------------------------------------------------------ */
  /*  Active data (selected file or manual entry)                              */
  /* ------------------------------------------------------------------------ */
  const selectedFile = useMemo(
    () => draftFiles.find((f) => f.id === selectedFileId) || null,
    [draftFiles, selectedFileId]
  );
  const selectedFileIndex = useMemo(
    () => draftFiles.findIndex((f) => f.id === selectedFileId),
    [draftFiles, selectedFileId]
  );

  const activeData = useMemo(() => {
    if (selectedFileId && fileDataMap[selectedFileId]) return fileDataMap[selectedFileId];
    return manualData;
  }, [selectedFileId, fileDataMap, manualData]);

  const headerData = activeData.headerData;
  // The Delivery challan series: the number it gives next, whether a number may be typed (setting dispatch.challan_number_typed)
  // and whether this user may go beyond the over-delivery allowance
  const { data: challanSeries } = useQuery({
    queryKey: ["dispatch-next-challan", headerData?.challanDate || ""],
    queryFn: async ({ signal }) => (await apiClient.get(`/dispatch/next-challan${headerData?.challanDate ? `?challanDate=${encodeURIComponent(headerData.challanDate)}` : ""}`, { signal }))?.data ?? null,
    staleTime: 30 * 1000,
    meta: { silent: true },
  });
  const challanTyped = challanSeries?.typed !== false;
  const lines = activeData.lines;
  // Each SOB's usable finished goods by batch (owner 2026-11-22: a line may choose the batch that goes; none: the oldest first)
  const [fgLots, setFgLots] = useState({});
  const sobsOnLines = [...new Set((lines || []).map((l) => String(l.sobLine || "").trim()).filter((x) => x && x !== "-"))].sort().join("|");
  useEffect(() => {
    for (const sob of sobsOnLines ? sobsOnLines.split("|") : []) {
      if (fgLots[sob]) continue;
      apiClient
        .get(`/dispatch/fg-lots?sobNo=${encodeURIComponent(sob)}`)
        .then((res) => setFgLots((m) => ({ ...m, [sob]: res.data || [] })))
        .catch(() => setFgLots((m) => ({ ...m, [sob]: [] })));
    }
  }, [sobsOnLines]); // eslint-disable-line react-hooks/exhaustive-deps
  activeChallanRef.current = headerData.challanNo || "";

  const updateActiveData = (updater) => {
    if (selectedFileId) {
      setFileDataMap((prev) => {
        const current = prev[selectedFileId] || createEmptyFileData();
        return { ...prev, [selectedFileId]: updater(current) };
      });
    } else {
      setManualData((prev) => updater(prev));
    }
  };

  const handleRotate = () => setPreviewRotation((prev) => (prev + 90) % 360);
  const handleFullView = () => {
    if (selectedFile?.url) window.open(selectedFile.url, "_blank");
  };

  /* ------------------------------------------------------------------------ */
  /*  Applying an SOB to a line                                                */
  /*                                                                           */
  /*  Quantity rule:                                                           */
  /*   - batch matched BY NAME   -> ordered = that batch's quantity            */
  /*   - SOB has batches, none matches -> ordered = 0 + warning (user picks)   */
  /*   - SOB has no batches      -> ordered = product (SOB) quantity           */
  /*  (batches are the JOB SHEET batches of this SOB number)                   */
  /* ------------------------------------------------------------------------ */
  const applySobToLine = useCallback(
    (l, sob, sessionLines, manual) => {
      const sobProdName = sobProductNameOf(sob);
      const batches = namedBatchesOf(sob);

      const matchedBatch = resolveSobBatch(batches, l.batchNo);
      const batchUnmatched = batches.length > 0 && !matchedBatch;
      const newBatchNo = matchedBatch ? matchedBatch.batchName : l.batchNo;

      const orderedQty = matchedBatch
        ? getBatchQty(matchedBatch)
        : batchUnmatched
          ? 0
          : Number(sob.totalQuantity) || 0;

      const prevDisp = getPreviouslyDispatchedQty(sob.sobNo, newBatchNo, null, sessionLines);
      const { balance, isOverrun } = computeBalance(orderedQty, prevDisp, l.dispatchQty);

      return {
        ...l,
        sobLine: sob.sobNo,
        fgBatch: l.sobLine === sob.sobNo ? l.fgBatch || "" : "",
        productName: l.productName || sobProdName,
        sobProductName: sobProdName,
        batchNo: newBatchNo,
        batchWarning: batchUnmatched
          ? `Batch "${l.batchNo || "-"}" not found in this SOB - select the correct batch.`
          : "",
        ordered: orderedQty,
        alreadyDisp: prevDisp,
        balance,
        isOverrun,
        status: lineStatusOf(orderedQty, prevDisp, l.dispatchQty),
        source: "From SOB",
        manualSob: manual,
        isAutoMatched: !manual,
      };
    },
    [getPreviouslyDispatchedQty]
  );

  /* ------------------------------------------------------------------------ */
  /*  ERP lookup + matching pipeline (used by upload AND by re-match)          */
  /* ------------------------------------------------------------------------ */
  const fetchErpContext = useCallback(
    async (header, inputLines, onProgress) => {
      const rawClient = String(header?.client || "").trim();

      const poTokens = splitPoTokens(header?.poNo);
      (inputLines || []).forEach((l) => {
        splitPoTokens(l.poNo).forEach((t) => {
          if (!poTokens.includes(t)) poTokens.push(t);
        });
      });

      const productKeywords = [];
      (inputLines || []).forEach((l) => {
        extractProductSearchKeywords(l.productName).forEach((kw) => {
          if (kw && kw.length >= 3 && !productKeywords.includes(kw)) productKeywords.push(kw);
        });
      });

      const cleanClient = rawClient
        .replace(/^(?:m[s\/]\.?|mr\.?|shree|shri|ms\.)\s*/i, "")
        .replace(/\b(?:private\s*limited|pvt\s*\.?\s*ltd|limited|ltd|llp|inc|corp)\b/gi, " ")
        .trim();
      const clientTokens = cleanClient.split(/\s+/).filter((w) => w.length >= 3);
      const primaryClientToken = clientTokens[0] || "";

      const targetedSobs = [];
      const targetedJobCards = [];

      try {
        if (onProgress) {
          onProgress(
            `Searching ERP for order records (${clientTokens.slice(0, 2).join(" ") || primaryClientToken || "Client"})...`
          );
        }
        const fetchPromises = [];

        let matchedClientId = null;
        if (primaryClientToken) {
          try {
            const cRes = await clientService.getAll({ search: primaryClientToken, limit: 5 });
            const cDocs = unwrapDocs(cRes);
            if (cDocs.length > 0) {
              const best =
                cDocs.find((c) => computeClientSimilarity(rawClient, c.clientName || c.name)) || cDocs[0];
              if (best && best._id) matchedClientId = best._id;
            }
          } catch {
            /* client lookup is optional */
          }
        }

        const pushQuery = (type, promise) =>
          fetchPromises.push(
            promise.then((docs) => ({ type, docs })).catch(() => ({ type, docs: [] }))
          );
        const query = (service, params) =>
          service.getAll(params).then((res) => unwrapDocs(res));

        if (matchedClientId) {
          // all SOBs of the matched client (paged: a big client is never cut off)
          pushQuery("sob", fetchAllPages(salesOrderBookingService, { filter: JSON.stringify({ client: matchedClientId }) }));
        }

        if (primaryClientToken) {
          pushQuery("js", query(jobSheetService, { search: primaryClientToken, limit: 150 }));
          pushQuery("sob", query(salesOrderBookingService, { search: primaryClientToken, limit: 150 }));
        }

        poTokens.forEach((po) => {
          pushQuery("sob", query(salesOrderBookingService, { search: po, limit: 50 }));
        });

        const searchFieldsJson = JSON.stringify(["product.productName", "products.productName", "sobNo", "poNo", "orderNo"]);
        productKeywords.forEach((kw) => {
          pushQuery("sob", query(salesOrderBookingService, { search: kw, searchFields: searchFieldsJson, limit: 50 }));
        });

        if (fetchPromises.length > 0) {
          const results = await Promise.all(fetchPromises);
          results.forEach((r) => {
            if (r.type === "sob") targetedSobs.push(...r.docs);
            if (r.type === "jc" || r.type === "js") targetedJobCards.push(...r.docs);
          });
        }
      } catch (err) {
        console.warn("Could not query ERP for targeted client/PO:", err);
      }

      // Fallback: nothing found -> active Job Sheets
      if (targetedJobCards.length === 0) {
        try {
          const [jsRes] = await Promise.all([
            jobSheetService.getAll({ limit: 100 }).catch(() => ({})),
          ]);
          targetedJobCards.push(...unwrapDocs(jsRes));
        } catch (err) {
          console.warn("Could not query active Job Sheets:", err);
        }
      }

      // Merge with what we already have (dedupe)
      const combinedMap = new Map();
      (availableSobsRef.current || []).filter(isSobInRange).forEach((s) => {
        const k = s._id || s.sobNo;
        if (k) combinedMap.set(String(k), s);
      });
      targetedSobs.filter(isSobInRange).forEach((s) => {
        const k = s._id || s.sobNo;
        if (k) combinedMap.set(String(k), s);
      });
      const combinedSobList = Array.from(combinedMap.values());

      // the matcher must know the full ERP vocabulary BEFORE it compares names
      setErpVocabulary(combinedSobList);

      if (combinedSobList.length > 0) {
        availableSobsRef.current = combinedSobList;
        setAvailableSobs(combinedSobList);
      }

      // Only Job Sheets whose SOB is inside the allowed range
      const sobNoSet = new Set(combinedSobList.map((s) => s.sobNo));
      const jobCards = targetedJobCards.filter((jc) => {
        const details =
          Array.isArray(jc.artWorkDetails) && jc.artWorkDetails.length > 0
            ? jc.artWorkDetails
            : Array.isArray(jc.jobCardNo?.artWorkDetails) && jc.jobCardNo.artWorkDetails.length > 0
              ? jc.jobCardNo.artWorkDetails
              : [];
        return details.some((d) => d.sobNo && sobNoSet.has(d.sobNo));
      });

      return { sobs: combinedSobList, jobCards, poTokens };
    },
    [isSobInRange]
  );

  // Takes challan lines -> returns lines with SOB / batch / ordered / previous / balance filled in
  const resolveLines = useCallback(
    async (header, inputLines, sessionLines, { onProgress, preserveManual = false } = {}) => {
      const { sobs, jobCards, poTokens } = await fetchErpContext(header, inputLines, onProgress);
      if (!inputLines || inputLines.length === 0) return [];

      // everything below is synchronous, so this value cannot leak into other handlers.
      // try/finally guarantees the ref is always cleared, even if something throws.
      resolveChallanRef.current = String(header?.challanNo || "");
      try {
        const generic = genericTokensRef.current;
        const client = header?.client || "";
        const qctx = { client, generic }; // context for the quantity / exact-name check
        const poClean = poTokens.map(cleanKey);

        // Lines that were picked by the user are never touched
        const isLocked = (l) => preserveManual && l.manualSob;
        const fresh = inputLines.map((l) => (isLocked(l) ? l : clearSobLink(l)));

        let working = fresh;
        if (sobs.length > 0 || jobCards.length > 0) {
          const toEnrich = fresh.filter((l) => !isLocked(l));
          const enriched = enrichLinesWithErpData(toEnrich, sobs, header, jobCards, { genericTokens: generic });
          const enrichedMap = new Map((enriched || []).map((l) => [l.id, l]));
          working = fresh
            .filter((l) => isLocked(l) || enrichedMap.has(l.id))
            .map((l) => (isLocked(l) ? l : enrichedMap.get(l.id)));
        }

        // Single candidate auto-assignment for lines that still have no SOB
        working = working.map((l) => {
          if (isLocked(l)) return l;
          if (l.sobLine && l.sobLine !== "-") return l;
          if (!l.productName || !l.productName.trim()) return l;

          // same rule as the matcher: size + pack + paper format + packaging type + significant words + brand words
          const matching = sobs.filter((sob) => {
            const sobProdName = sobProductNameOf(sob);
            if (!sobProdName) return false;
            return isSobNameCompatible(l.productName, sobProdName, client, generic);
          });

          // when several SOBs fit, prefer the EXACT product name before PO / batch tie-breakers
          const pool = preferExact(matching, l.productName, client, generic);

          let chosen = null;
          if (pool.length === 1) {
            chosen = pool[0];
          } else if (pool.length > 1) {
            const linePo = [...poClean, ...splitPoTokens(l.poNo).map(cleanKey)];
            const poMatches = pool.filter((sob) => {
              const sPo = cleanKey(sob.poNo);
              return sPo && linePo.some((tok) => sPo === tok || sPo.includes(tok) || tok.includes(sPo));
            });
            if (poMatches.length === 1) {
              chosen = poMatches[0];
            } else {
              const batchMatches = pool.filter((sob) =>
                namedBatchesOf(sob).some((b) => isBatchNameMatch(b.batchName, l.batchNo))
              );
              if (batchMatches.length === 1) {
                chosen = batchMatches[0];
              } else {
                // still several SOBs with this exact name: the one whose quantity is nearest wins
                const narrowed = batchMatches.length > 1 ? batchMatches : poMatches.length > 1 ? poMatches : pool;
                chosen = pickClosestByQty(narrowed, l);
              }
            }
          }

          return chosen ? applySobToLine(l, chosen, sessionLines, false) : l;
        });

        // Final safety check: an automatic link is kept ONLY if the SOB's own product
        // really is the same product as the challan line. Otherwise the link (and every
        // number that came from it) is removed.
        working = working.map((l) => {
          if (isLocked(l)) return l;
          if (!l.sobLine || l.sobLine === "-") return l;
          const sob = findSobIn(sobs, l.sobLine);
          const sobName = sobProductNameOf(sob) || l.sobProductName || "";
          if (sobName && isSobNameCompatible(l.productName, sobName, client, generic)) return l;
          return clearSobLink(l);
        });

        // Quantity check: if the dispatch quantity does not fit the linked SOB (far above it, or
        // far below it for a non-exact name match), this is probably another SOB of the same
        // product. Use the single SOB that fits, otherwise remove the link (the user can still
        // pick one manually).
        working = working.map((l) => {
          if (isLocked(l) || !l.sobLine || l.sobLine === "-") return l;
          const cur = findSobIn(sobs, l.sobLine);
          if (!cur || qtyFitsSob(l, cur, sessionLines, qctx).ok || isPartOf(l, cur, sobs, poClean, qctx)) return l;

          const alts = preferExact(
            sobs.filter(
              (s) =>
                s.sobNo !== l.sobLine &&
                isSobNameCompatible(l.productName, sobProductNameOf(s), client, generic) &&
                qtyFitsSob(l, s, sessionLines, qctx).ok
            ),
            l.productName,
            client,
            generic
          );
          // an exact-name link is never replaced by a looser name
          const curExact = compareProductNames(l.productName, sobProductNameOf(cur), client, generic).exact;
          const altPool = curExact
            ? alts.filter((s) => compareProductNames(l.productName, sobProductNameOf(s), client, generic).exact)
            : alts;

          let pick = null;
          if (altPool.length === 1) {
            pick = altPool[0];
          } else if (altPool.length > 1) {
            const byPo = altPool.filter((s) => {
              const sPo = cleanKey(s.poNo);
              return sPo && poClean.some((tok) => sPo === tok || sPo.includes(tok) || tok.includes(sPo));
            });
            pick = byPo.length === 1 ? byPo[0] : pickClosestByQty(byPo.length > 1 ? byPo : altPool, l);
          }
          if (pick) return applySobToLine(l, pick, sessionLines, false);

          return clearSobLink(l);
        });

        // Previous dispatch (database + earlier challans of this session) and balance
        const finalLines = working.map((l) => {
          const prevDisp = getPreviouslyDispatchedQty(l.sobLine, l.batchNo, null, sessionLines);
          const { balance, isOverrun } = computeBalance(l.ordered, prevDisp, l.dispatchQty);
          return {
            ...l,
            isAutoMatched: Boolean(l.sobLine && l.sobLine !== "-") && !l.manualSob,
            alreadyDisp: prevDisp,
            balance,
            isOverrun,
            status: lineStatusOf(l.ordered, prevDisp, l.dispatchQty),
          };
        });
        return finalLines;
      } finally {
        resolveChallanRef.current = "";
      }
    },
    [fetchErpContext, applySobToLine, getPreviouslyDispatchedQty, qtyFitsSob, isPartOf]
  );

  /* ------------------------------------------------------------------------ */
  /*  Re-match (button + automatic when Client / PO is edited)                 */
  /* ------------------------------------------------------------------------ */
  const handleRematch = useCallback(
    async (fileId, { silent = false } = {}) => {
      const data = fileId ? fileDataMapRef.current[fileId] : manualDataRef.current;
      if (!data) return;

      const key = `${(data.headerData.client || "").trim()}|${(data.headerData.poNo || "").trim()}`;
      resolvedKeyRef.current[fileId || "__manual__"] = key;

      setIsRematching(true);
      try {
        const session = getSessionLinesBefore(fileId);
        const resolved = await resolveLines(data.headerData, data.lines || [], session, { preserveManual: true });
        const map = new Map(resolved.map((l) => [l.id, l]));

        const apply = (prev) => ({
          ...prev,
          lines: prev.lines.map((l) => {
            const r = map.get(l.id);
            if (!r) return l;
            // keep whatever quantity the user has typed meanwhile
            const merged = { ...r, dispatchQty: l.dispatchQty };
            const { balance, isOverrun } = computeBalance(merged.ordered, merged.alreadyDisp, merged.dispatchQty);
            return {
              ...merged,
              balance,
              isOverrun,
              status: lineStatusOf(merged.ordered, merged.alreadyDisp, merged.dispatchQty),
            };
          }),
        });

        if (fileId) {
          setFileDataMap((prev) => (prev[fileId] ? { ...prev, [fileId]: apply(prev[fileId]) } : prev));
        } else {
          setManualData(apply);
        }

        if (!silent) {
          toast({
            title: "SOBs re-matched",
            description: "Lines picked manually were kept as they are.",
            status: "success",
            duration: 2500,
            isClosable: true,
          });
        }
      } catch (err) {
        console.warn("Re-match failed:", err);
        if (!silent) {
          toast({
            title: "Could not re-match",
            description: err?.message || "Please try again.",
            status: "error",
            duration: 3500,
            isClosable: true,
          });
        }
      } finally {
        setIsRematching(false);
      }
    },
    [getSessionLinesBefore, resolveLines, toast]
  );

  // When the user edits Client or PO No, match again (debounced)
  useEffect(() => {
    if (isParsing) return;
    const rid = selectedFileId || "__manual__";
    const client = (headerData.client || "").trim();
    const po = (headerData.poNo || "").trim();
    if (!client && !po) return;
    if (resolvedKeyRef.current[rid] === `${client}|${po}`) return;

    const timer = setTimeout(() => {
      handleRematch(selectedFileId, { silent: true });
    }, 700);
    return () => clearTimeout(timer);
  }, [headerData.client, headerData.poNo, selectedFileId, isParsing, handleRematch]);

  /* ------------------------------------------------------------------------ */
  /*  Dropdown options for each line                                           */
  /*                                                                           */
  /*  The line's current SOB is ALWAYS part of the list, and SOBs without a    */
  /*  client name are accepted here exactly like in the matcher.               */
  /*  The EXACT product-name match is ranked first (10x1x10 before 1x10).      */
  /* ------------------------------------------------------------------------ */
  const getSobsForLine = useCallback(
    (line) => {
      if (!availableSobs || availableSobs.length === 0) {
        // Even without a loaded list, never hide the SOB the line is already linked to
        if (line.sobLine && line.sobLine !== "-") {
          return [
            {
              sobNo: line.sobLine,
              productName: line.sobProductName || "",
              label: line.sobProductName ? `${line.sobLine} — ${line.sobProductName}` : line.sobLine,
              isSimilar: false,
              isExact: false,
              poMatches: false,
              packagingTypeMatches: false,
              relevanceScore: 9999,
              sharedWordCount: 0,
              qtyDiff: Infinity,
              isSelected: true,
              isDisabled: false,
            },
          ];
        }
        return [];
      }

      const currentClient = (headerData.client || "").trim();
      const poTokens = (headerData.poNo || "")
        .split(/[,;\/\s]+/)
        .map(cleanKey)
        .filter((p) => p && p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p));

      let pool = availableSobs.filter(isSobInRange);
      if (currentClient) {
        const clientSobs = pool.filter((sob) => {
          const sobClient = sobClientNameOf(sob);
          // same rule as the matcher: an SOB without a client name is not excluded
          if (!sobClient) return true;
          return computeClientSimilarity(currentClient, sobClient);
        });
        if (clientSobs.length > 0) pool = clientSobs;
      }

      const linePackagingType = extractPackagingType(line.productName);
      const lineSizes = extractSizeTokens(line.productName);
      const lineBrandTokens = extractDistinctBrandTokens(line.productName, currentClient, genericTokens);

      const mapped = pool.map((sob) => {
        const sobProdName = sobProductNameOf(sob);

        const sobPackagingType = extractPackagingType(sobProdName);
        const packagingTypeMatches = Boolean(
          linePackagingType && sobPackagingType && linePackagingType === sobPackagingType
        );
        const packagingTypeConflicts = Boolean(hasIncompatiblePackagingTypes(line.productName, sobProdName));

        const sobPo = cleanKey(sob.poNo);
        const poMatches = Boolean(
          poTokens.length > 0 &&
          sobPo &&
          poTokens.some((tok) => sobPo === tok || sobPo.includes(tok) || tok.includes(sobPo))
        );

        const cmp = compareProductNames(line.productName, sobProdName, currentClient, genericTokens);
        const isSimilar = cmp.compatible && !packagingTypeConflicts;
        const isExact = isSimilar && cmp.exact;
        const isCurrentlySelected = Boolean(line.sobLine && line.sobLine === sob.sobNo);

        const sobBrandTokens = extractDistinctBrandTokens(sobProdName, currentClient, genericTokens);
        let sharedWordCount = 0;
        lineBrandTokens.forEach((lw) => {
          if (sobBrandTokens.some((sw) => sw === lw || isWordMatch(lw, sw))) sharedWordCount++;
        });
        if (areBrandTokensMatching(lineBrandTokens, sobBrandTokens)) {
          sharedWordCount = Math.max(sharedWordCount, 1);
        }

        let relevanceScore = 0;
        if (isCurrentlySelected) relevanceScore += 5000;
        if (isSimilar) relevanceScore += 2000;
        if (isExact) relevanceScore += 1000;
        if (poMatches) relevanceScore += 500;
        relevanceScore += sharedWordCount * 100;
        if (sharedWordCount > 0 && packagingTypeMatches) relevanceScore += 150;

        const sobSizes = extractSizeTokens(sobProdName);
        if (lineSizes.length > 0 && sobSizes.length > 0 && lineSizes.some((s) => sobSizes.includes(s))) {
          if (sharedWordCount > 0) relevanceScore += 150;
        }

        const lineFormats = extractPaperFormatTokens(line.productName);
        const sobFormats = extractPaperFormatTokens(sobProdName);
        if (lineFormats.length > 0 && sobFormats.length > 0) {
          relevanceScore += lineFormats.some((f) => sobFormats.includes(f)) ? 250 : -500;
        }

        let qtyDiff = Infinity;
        const lineQty = Number(line.dispatchQty) || 0;
        if (lineQty > 0) {
          const validQtys = [
            Number(sob.totalQuantity) || 0,
            ...(Array.isArray(sob.batches) ? sob.batches.map(getBatchQty) : []),
          ].filter((q) => q > 0);
          if (validQtys.length > 0) {
            let closestQty = validQtys[0];
            validQtys.forEach((q) => {
              const diff = Math.abs(q - lineQty);
              if (diff < qtyDiff) {
                qtyDiff = diff;
                closestQty = q;
              }
            });
            const percentDiff = closestQty > 0 ? qtyDiff / closestQty : 1;
            if (qtyDiff === 0) relevanceScore += 300;
            else if (percentDiff <= 0.1) relevanceScore += 200;
            else if (percentDiff <= 0.25) relevanceScore += 100;
            else if (percentDiff <= 0.5) relevanceScore += 50;
          }
        }

        return {
          sobNo: sob.sobNo,
          productName: sobProdName,
          label: sobProdName ? `${sob.sobNo} — ${sobProdName}` : sob.sobNo,
          isSimilar,
          isExact,
          poMatches,
          packagingTypeMatches,
          relevanceScore,
          sharedWordCount,
          qtyDiff,
          isSelected: isCurrentlySelected,
          isDisabled: false,
        };
      });

      // The SOB the line is linked to must always be selectable, whatever the filters said
      if (line.sobLine && line.sobLine !== "-" && !mapped.some((o) => o.sobNo === line.sobLine)) {
        const cur = findSobIn(availableSobs, line.sobLine);
        const curName = line.sobProductName || (cur ? sobProductNameOf(cur) : "");
        mapped.push({
          sobNo: line.sobLine,
          productName: curName,
          label: curName ? `${line.sobLine} — ${curName}` : line.sobLine,
          isSimilar: false,
          isExact: false,
          poMatches: false,
          packagingTypeMatches: false,
          relevanceScore: 9999,
          sharedWordCount: 0,
          qtyDiff: Infinity,
          isSelected: true,
          isDisabled: false,
        });
      }

      return mapped.sort((a, b) => {
        if (a.isSelected && !b.isSelected) return -1;
        if (!a.isSelected && b.isSelected) return 1;
        if (b.relevanceScore !== a.relevanceScore) return b.relevanceScore - a.relevanceScore;
        if (a.isSimilar && !b.isSimilar) return -1;
        if (!a.isSimilar && b.isSimilar) return 1;
        if (a.packagingTypeMatches && !b.packagingTypeMatches) return -1;
        if (!a.packagingTypeMatches && b.packagingTypeMatches) return 1;
        if (a.poMatches && !b.poMatches) return -1;
        if (!a.poMatches && b.poMatches) return 1;
        if (a.qtyDiff !== b.qtyDiff) return (a.qtyDiff || Infinity) - (b.qtyDiff || Infinity);
        return (b.sobNo || "").localeCompare(a.sobNo || "");
      });
    },
    [availableSobs, headerData.client, headerData.poNo, genericTokens, isSobInRange]
  );

  // One place that decides what the SOB dropdown and the batch cell of a row show
  const getLineSobContext = (line) => {
    const options = getSobsForLine(line);
    let hasExactSingle = options.length === 1 && options[0].isSimilar;
    if (hasExactSingle && !(line.sobLine && line.sobLine !== "-")) {
      const only = findSobIn(availableSobs, options[0].sobNo);
      if (
        !only ||
        !qtyFitsSob(line, only, getSessionLinesBefore(selectedFileId), {
          client: headerData.client,
          generic: genericTokens,
        }).ok
      ) {
        hasExactSingle = false;
      }
    }
    const singleSobNo = hasExactSingle ? options[0].sobNo : "";
    const isCurrentValid = Boolean(line.sobLine && options.some((o) => o.sobNo === line.sobLine));
    const effectiveSobValue = isCurrentValid ? line.sobLine : singleSobNo;
    return { options, hasExactSingle, effectiveSobValue };
  };

  // Auto-select the SOB when a line has exactly one matching candidate (works for uploaded files too)
  useEffect(() => {
    if (isParsing) return;
    if (!lines || lines.length === 0 || !availableSobs || availableSobs.length === 0) return;

    const isFree = (l) => !l.manualSob && !(l.sobLine && l.sobLine !== "-");
    const session = getSessionLinesBefore(selectedFileId);
    const qctx = { client: headerData.client, generic: genericTokens };

    // the single matching SOB of a free line, only if its quantity fits
    const pickable = (l) => {
      if (!isFree(l)) return null;
      const opts = getSobsForLine(l);
      if (opts.length !== 1 || !opts[0].isSimilar) return null;
      const sob = findSobIn(availableSobs, opts[0].sobNo);
      if (!sob) return null;
      return qtyFitsSob(l, sob, session, qctx).ok ? sob : null;
    };

    if (!lines.some((l) => pickable(l))) return;

    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        const sob = pickable(l);
        return sob ? applySobToLine(l, sob, session, false) : l;
      }),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, availableSobs, getSobsForLine, isParsing, selectedFileId, headerData.client, genericTokens]);

  /* ------------------------------------------------------------------------ */
  /*  Header / file handlers                                                   */
  /* ------------------------------------------------------------------------ */
  const handleHeaderChange = (field, value) => {
    updateActiveData((prev) => ({
      ...prev,
      headerData: { ...prev.headerData, [field]: value },
    }));
    if (errors[field]) setErrors((prev) => ({ ...prev, [field]: "" }));
  };

  const handleFileChange = async (e) => {
    const rawSelectedFiles = Array.from(e.target.files || []);
    if (rawSelectedFiles.length === 0) return;

    const isPdf = (file) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    const validPdfFiles = rawSelectedFiles.filter(isPdf);
    const nonPdfFiles = rawSelectedFiles.filter((f) => !isPdf(f));

    if (nonPdfFiles.length > 0) {
      toast({
        title: "Invalid File Type",
        description: "Only PDF delivery challans are supported. Images (JPG, PNG) are not allowed.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    }

    if (validPdfFiles.length === 0) {
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const currentCount = draftFiles.length;
    if (currentCount >= MAX_FILES) {
      toast({
        title: "Limit Reached",
        description: `Maximum ${MAX_FILES} files allowed per batch.`,
        status: "warning",
        duration: 3000,
        isClosable: true,
      });
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    const availableSlots = MAX_FILES - currentCount;
    const filesToAdd = validPdfFiles.slice(0, availableSlots);

    if (validPdfFiles.length > availableSlots) {
      toast({
        title: "File Limit Reached",
        description: `Only ${availableSlots} more file(s) could be added (max ${MAX_FILES} per batch).`,
        status: "warning",
        duration: 3500,
        isClosable: true,
      });
    }

    const newFiles = filesToAdd.map((file, idx) => ({
      id: `${Date.now()}_${idx}`,
      name: file.name,
      size: `${(file.size / 1024).toFixed(1)} KB`,
      type: file.type,
      url: URL.createObjectURL(file),
      rawFile: file,
    }));

    // Show the files immediately
    setDraftFiles((prev) => [...prev, ...newFiles]);
    if (newFiles.length > 0) setSelectedFileId(newFiles[0].id);

    const initialEntries = {};
    newFiles.forEach((f) => {
      initialEntries[f.id] = createEmptyFileData();
    });
    setFileDataMap((prev) => ({ ...prev, ...initialEntries }));

    setIsParsing(true);

    // Lines of challans already in the list count as "previous dispatch" for the new ones
    const sessionAcc = draftFilesRef.current.flatMap((df) => fileDataMapRef.current[df.id]?.lines || []);
    const updatedEntries = {};
    let emptyCount = 0;

    for (let i = 0; i < newFiles.length; i++) {
      const fileItem = newFiles[i];
      setParsingProgress(`Parsing file ${i + 1} of ${newFiles.length}: ${fileItem.name}...`);
      try {
        const parsed = await parseChallanPdfFile(fileItem.rawFile);

        // The name printed on the challan is often not the ERP name: find the registered client
        if (erpClientNamesRef.current.length === 0) {
          try {
            erpClientNamesRef.current = clientNamesOf(await fetchAllPages(clientService));
          } catch {
            /* keep the printed name */
          }
        }
        const erpClient = resolveErpClientName(
          [parsed.header.clientCandidates, parsed.header.clientFallbackLines],
          erpClientNamesRef.current
        );
        if (erpClient) parsed.header.client = erpClient;

        const resolvedLines = await resolveLines(parsed.header, parsed.lines || [], sessionAcc, {
          onProgress: setParsingProgress,
        });

        if (resolvedLines.length === 0) emptyCount++;
        sessionAcc.push(...resolvedLines);

        const headerForState = {
          challanNo: parsed.header.challanNo || "",
          challanDate: parsed.header.challanDate || getToday(),
          dispatchType: "",
          client: parsed.header.client || "",
          poNo: parsed.header.poNo || "",
          shipToAddress: parsed.header.shipToAddress || "",
          transporter: parsed.header.transporter || "-",
          lrDocketNo: parsed.header.lrDocketNo || "-",
          vehicleNo: parsed.header.vehicleNo || "",
          eWayBillNo: "",
        };

        // remember what we matched against, so the auto re-match does not run again
        resolvedKeyRef.current[fileItem.id] = `${headerForState.client.trim()}|${headerForState.poNo.trim()}`;

        updatedEntries[fileItem.id] = {
          headerData: headerForState,
          lines: resolvedLines,
          boxesCount: parsed.boxesCount || 0,
          grossWeight: 0,
          declaredTotalQty: parsed.declaredTotalQty || 0,
          parseWarnings: parsed.warnings || [],
        };
      } catch (err) {
        console.error(`Error parsing ${fileItem.name}:`, err);
        toast({
          title: "Could not read file",
          description: `${fileItem.name}: ${err?.message || "unknown error"}. You can fill the details manually.`,
          status: "error",
          duration: 5000,
          isClosable: true,
        });
      }
    }

    // data first, then the parsing flag (so effects never see half-updated state)
    if (Object.keys(updatedEntries).length > 0) {
      setFileDataMap((prev) => ({ ...prev, ...updatedEntries }));
    }
    setIsParsing(false);
    setParsingProgress("");

    toast({
      title: "Challan File(s) Processed",
      description: `Processed ${newFiles.length} Delivery Challan file(s). Check the quantities, then review each file's details.`,
      status: "success",
      duration: 3500,
      isClosable: true,
    });
    if (emptyCount > 0) {
      toast({
        title: "No items detected",
        description: `${emptyCount} file(s) had no readable product lines. Please add the lines manually.`,
        status: "warning",
        duration: 5000,
        isClosable: true,
      });
    }

    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleRemoveFile = (fileId) => {
    const target = draftFiles.find((f) => f.id === fileId);
    if (target?.url) URL.revokeObjectURL(target.url);
    const remaining = draftFiles.filter((f) => f.id !== fileId);
    setDraftFiles(remaining);
    if (selectedFileId === fileId) {
      setSelectedFileId(remaining.length > 0 ? remaining[0].id : null);
    }
    setFileDataMap((prev) => {
      const next = { ...prev };
      delete next[fileId];
      return next;
    });
    delete resolvedKeyRef.current[fileId];
    toast({ title: "File removed", status: "info", duration: 2000, isClosable: true });
  };

  /* ------------------------------------------------------------------------ */
  /*  Line handlers                                                            */
  /* ------------------------------------------------------------------------ */
  const handleSobChange = (lineId, selectedSobNo) => {
    const selectedSob = findSobIn(availableSobs, selectedSobNo);
    const session = getSessionLinesBefore(selectedFileId);
    // Typed by hand: the SOB says its client and PO, when none is filled yet
    const c = selectedSob?.client;
    const sobClient = (typeof c === "string" ? "" : c?.clientName) || selectedSob?.clientName || "";
    const fillClient = Boolean(sobClient) && !String(headerData.client || "").trim();
    if (fillClient && errors.client) setErrors((prev) => ({ ...prev, client: "" }));

    updateActiveData((prev) => ({
      ...prev,
      ...(fillClient ? { headerData: { ...prev.headerData, client: sobClient, poNo: prev.headerData.poNo || selectedSob.poNo || "" } } : {}),
      lines: prev.lines.map((l) => {
        if (l.id !== lineId) return l;
        if (!selectedSobNo) {
          return {
            ...l,
            sobLine: "",
            sobProductName: "",
            ordered: 0,
            alreadyDisp: 0,
            balance: 0,
            isOverrun: false,
            batchWarning: "",
            status: "Open",
            manualSob: true,
            isAutoMatched: false,
          };
        }
        if (!selectedSob) {
          // SOB details are not loaded: do not keep numbers that belonged to the previous SOB
          const prevDisp = getPreviouslyDispatchedQty(selectedSobNo, l.batchNo, null, session);
          const { balance, isOverrun } = computeBalance(0, prevDisp, l.dispatchQty);
          return {
            ...l,
            sobLine: selectedSobNo,
            ordered: 0,
            alreadyDisp: prevDisp,
            balance,
            isOverrun,
            status: "Open",
            manualSob: true,
            isAutoMatched: false,
          };
        }
        return applySobToLine(l, selectedSob, session, true);
      }),
    }));
  };

  const handleBatchChange = (lineId, newBatchName) => {
    const session = getSessionLinesBefore(selectedFileId);
    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.id !== lineId) return l;

        const currentSob = findSobIn(availableSobs, l.sobLine);
        const batches = namedBatchesOf(currentSob);
        const matchedBatch = batches.find(
          (b) => isBatchNameMatch(b.batchName, newBatchName) || b.batchName === newBatchName
        );

        // batch picked -> its quantity | SOB has batches but typed name matches none -> 0 | no batches -> product qty
        const orderedQty = matchedBatch
          ? getBatchQty(matchedBatch)
          : batches.length > 0
            ? 0
            : Number(currentSob?.totalQuantity) || Number(l.ordered) || 0;

        const prevDisp = getPreviouslyDispatchedQty(l.sobLine, newBatchName, null, session);
        const { balance, isOverrun } = computeBalance(orderedQty, prevDisp, l.dispatchQty);

        return {
          ...l,
          batchNo: newBatchName,
          batchWarning:
            batches.length > 0 && !matchedBatch && newBatchName
              ? `Batch "${newBatchName}" not found in this SOB - select the correct batch.`
              : "",
          ordered: orderedQty,
          alreadyDisp: prevDisp,
          balance,
          isOverrun,
          status: lineStatusOf(orderedQty, prevDisp, l.dispatchQty),
        };
      }),
    }));
  };

  const handleAddLine = () => {
    const newLine = {
      id: `row_${Date.now()}`,
      sobLine: "",
      productName: "",
      batchNo: "",
      ordered: 0,
      alreadyDisp: 0,
      balance: 0,
      dispatchQty: 0,
      uom: DEFAULT_UOM,
      source: "Manual",
      manualSob: false,
    };
    updateActiveData((prev) => ({ ...prev, lines: [...prev.lines, newLine] }));
  };

  const handleRemoveLine = (id) => {
    updateActiveData((prev) => ({ ...prev, lines: prev.lines.filter((l) => l.id !== id) }));
  };

  const handleLineChange = (id, field, val) => {
    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.id !== id) return l;
        const updated = { ...l, [field]: val };
        const already = Number(l.alreadyDisp) || 0;
        if (field === "dispatchQty") {
          const { balance, isOverrun } = computeBalance(l.ordered, already, val);
          updated.balance = balance;
          updated.isOverrun = isOverrun;
          updated.qtyWarning = ""; // user has checked / corrected this quantity
          updated.status = lineStatusOf(l.ordered, already, val);
        } else if (field === "ordered") {
          const { balance, isOverrun } = computeBalance(val, already, l.dispatchQty);
          updated.balance = balance;
          updated.isOverrun = isOverrun;
          updated.status = lineStatusOf(val, already, l.dispatchQty);
        }
        return updated;
      }),
    }));
  };

  /* ------------------------------------------------------------------------ */
  /*  Totals / checks                                                          */
  /* ------------------------------------------------------------------------ */
  const totalDispatchQty = useMemo(() => lines.reduce((acc, l) => acc + (Number(l.dispatchQty) || 0), 0), [lines]);
  const totalOrderedQty = useMemo(() => lines.reduce((acc, l) => acc + (Number(l.ordered) || 0), 0), [lines]);

  const declaredTotalQty = Number(activeData.declaredTotalQty) || 0;
  const qtyMismatch = declaredTotalQty > 0 && Math.abs(totalDispatchQty - declaredTotalQty) > 0.5;
  const parseWarnings = activeData.parseWarnings || [];

  /* ------------------------------------------------------------------------ */
  /*  Save                                                                     */
  /* ------------------------------------------------------------------------ */
  // No challan number typed: the Delivery challan series gives it when the dispatch is saved
  const validateForm = () => {
    const newErrors = {};
    if (!headerData.challanDate) newErrors.challanDate = "Challan Date is required";
    if (!headerData.client?.trim()) newErrors.client = "Client is required";
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleSave = async () => {
    if (isSaving) return;
    if (isParsing || isRematching) {
      toast({ title: "Please wait", description: "The SOBs are still being matched.", status: "info", duration: 3000, isClosable: true });
      return;
    }

    // What to save: every uploaded challan (when more than one), else the form
    const drafts = draftFiles.map((df) => ({ id: df.id, name: df.name, data: fileDataMap[df.id] })).filter((r) => r.data);
    let records;
    if (drafts.length > 1) {
      const invalid = drafts.filter((r) => !r.data.headerData?.client?.trim() || !r.data.headerData?.challanDate);
      if (invalid.length > 0) {
        setSelectedFileId(invalid[0].id);
        toast({ title: "Required Fields Missing", description: `Date and Client are required in: ${invalid.map((r) => r.name).join(", ")}`, status: "warning", duration: 5000, isClosable: true });
        return;
      }
      records = drafts;
    } else {
      if (!validateForm()) {
        toast({ title: "Required Fields Missing", description: "Please fill all required challan header details.", status: "warning", duration: 3000, isClosable: true });
        return;
      }
      records = [{ id: selectedFileId, data: activeData }];
    }

    // Typing switched off: a number is never sent (the series numbers it)
    const numberOf = (r) => (challanTyped ? r.data.headerData.challanNo?.trim() || "" : "");

    // A typed challan number is once in this upload
    const seen = new Set();
    for (const r of records) {
      const k = numberOf(r).toLowerCase();
      if (k && seen.has(k)) {
        toast({ title: "Duplicate Challan No", description: `Challan "${numberOf(r)}" is more than once in this upload.`, status: "warning", duration: 4500, isClosable: true });
        return;
      }
      if (k) seen.add(k);
    }

    // The quantities against the total printed on the challan
    const mismatched = records.filter((r) => {
      const declared = Number(r.data.declaredTotalQty) || 0;
      const sum = (r.data.lines || []).reduce((a, l) => a + (Number(l.dispatchQty) || 0), 0);
      return declared > 0 && Math.abs(sum - declared) > 0.5;
    });
    if (mismatched.length > 0 && !window.confirm(`The dispatch quantity is not the challan's total in: ${mismatched.map((r) => numberOf(r) || r.name || "this challan").join(", ")}.\n\nSave anyway?`)) return;

    setIsSaving(true);
    try {
      // What went before, read again, so the quantities are never from old data
      const docs = await fetchAllPages(dispatchService);
      if (docs.length > 0) {
        existingDispatchesRef.current = docs;
        setExistingDispatches(docs);
      }

      const saved = [];
      const savedIds = new Set();
      // Each challan is saved on its own: what went and what was refused (with the server's reason) are said apart
      const failed = [];
      const sessionAcc = []; // lines of the challans saved earlier in this save

      for (const r of records) {
        const item = r.data;
        const cNo = numberOf(r);
        const linesToSave = [];

        (item.lines || []).forEach((l) => {
          const ord = Number(l.ordered) || 0;
          const disp = Number(l.dispatchQty) || 0;
          const already = getPreviouslyDispatchedQty(l.sobLine, l.batchNo, cNo, sessionAcc);
          // An order already fully dispatched may still send what it produced beyond it: the server's check decides, never
          // a guess here. A done line with nothing typed for this challan is only left out
          if (ord > 0 && already >= ord && disp <= 0) return;
          linesToSave.push({
            sobNo: l.sobLine || "",
            productName: l.sobProductName || sobProductNameOf(findSobIn(availableSobsRef.current, l.sobLine)) || l.productName || "",
            batchNo: l.batchNo || "",
            fgBatch: l.fgBatch || "",
            ordered: ord,
            produced: l.produced != null && !isNaN(Number(l.produced)) ? Number(l.produced) : null,
            alreadyDisp: already,
            balance: computeBalance(ord, already, disp).balance,
            dispatchQty: disp,
            uom: l.uom || DEFAULT_UOM,
            status: lineStatusOf(ord, already, disp),
            source: l.source || "",
          });
        });

        if (linesToSave.length === 0) {
          failed.push({ challanNo: cNo || "", reason: "it has nothing to send (its products are already dispatched and no quantity is typed)" });
          continue;
        }

        const h = item.headerData;
        const payload = {
          challanNo: cNo,
          challanDate: h.challanDate || getToday(),
          dispatchType: h.dispatchType || "standard",
          client: h.client?.trim(),
          poNo: h.poNo?.trim() || "",
          shipToAddress: h.shipToAddress?.trim() || "",
          transporter: h.transporter?.trim() || "",
          lrDocketNo: h.lrDocketNo?.trim() || "",
          vehicleNo: h.vehicleNo?.trim() || "",
          eWayBillNo: h.eWayBillNo?.trim() || "",
          boxesCount: Number(item.boxesCount) || 0,
          grossWeight: Number(item.grossWeight) || 0,
          // Beyond the over-delivery allowance: why (only for whoever may)
          ...(h.overDeliveryReason?.trim() ? { overDeliveryReason: h.overDeliveryReason.trim() } : {}),
          lines: linesToSave,
        };

        let res;
        try {
          res = await dispatchService.create(payload);
        } catch (err) {
          failed.push({ challanNo: cNo || "", reason: err?.response?.data?.message || err?.message || "it could not be saved" });
          continue;
        }
        const made = res?.data?.data || res?.data || payload;
        saved.push({ ...payload, ...(made && typeof made === "object" ? made : {}), createdAt: made?.createdAt || new Date().toISOString(), challanDate: payload.challanDate });
        if (r.id) savedIds.add(r.id);
        linesToSave.forEach((ln) => sessionAcc.push({ sobLine: ln.sobNo, batchNo: ln.batchNo, dispatchQty: ln.dispatchQty }));
      }

      if (failed.length > 0) {
        toast({
          title: failed.length === 1 ? ["Challan", failed[0].challanNo, "not saved"].filter(Boolean).join(" ") : `${failed.length} challans not saved`,
          description: `${failed.map((f) => [failed.length > 1 && f.challanNo, f.reason].filter(Boolean).join(": ")).join(". ")}${saved.length > 0 ? `. Saved: ${saved.map((d) => d.challanNo).join(", ")}.` : ""}`,
          status: "error",
          duration: 10000,
          isClosable: true,
        });
      }
      if (saved.length > 0) {
        toast({
          title: saved.length === 1 ? "Challan Saved" : "Challans Saved",
          description: `Delivery Challan ${saved.map((d) => d.challanNo).join(", ")} saved and dispatched.`,
          status: "success",
          duration: 3500,
          isClosable: true,
        });
        if (failed.length === 0) {
          navigate("/admin/dispatch", { state: { newlyCreatedDispatches: saved } });
        } else {
          // Some refused: the page stays with only those, to correct and save again
          const left = draftFiles.filter((df) => !savedIds.has(df.id));
          setDraftFiles(left);
          setSelectedFileId(left[0]?.id ?? null);
          setExistingDispatches((list) => [...saved, ...list]);
        }
      }
    } catch (err) {
      console.error("Error saving dispatch record:", err);
      toast({ title: "Failed to Save", description: err?.response?.data?.message || err?.message || "An error occurred while saving the dispatch.", status: "error", duration: 4000, isClosable: true });
    } finally {
      setIsSaving(false);
    }
  };

  /* ------------------------------------------------------------------------ */
  /*  Render                                                                   */
  /* ------------------------------------------------------------------------ */
  return (
    <>
      <Helmet>
        <title>New Dispatch Entry | Parthoffset</title>
      </Helmet>

      <Box
        position="relative"
        h={{ base: "auto", lg: "calc(100vh - 120px)" }}
        maxH={{ base: "none", lg: "calc(100vh - 120px)" }}
        w="100%"
        overflow={{ base: "visible", lg: "hidden" }}
        px={3}
        pb={2}
      >
        {isParsing && (
          <Flex
            position="absolute"
            top={0}
            left={0}
            right={0}
            bottom={0}
            bg="rgba(255, 255, 255, 0.78)"
            backdropFilter="blur(2px)"
            zIndex={1500}
            cursor="wait"
            pointerEvents="all"
            align="center"
            justify="center"
          >
            <VStack
              spacing={3}
              bg="white"
              p={6}
              borderRadius="xl"
              boxShadow="2xl"
              border="1px solid #CBD5E1"
              textAlign="center"
              maxW="420px"
            >
              <Spinner size="xl" color="brand.500" thickness="4px" speed="0.7s" />
              <Text fontWeight="bold" fontSize="md" color="gray.800">
                Resolving Order Records & SOBs...
              </Text>
              <Text fontSize="xs" color="gray.600">
                {parsingProgress || "Checking ERP records across POs and products. Please wait until matching completes."}
              </Text>
            </VStack>
          </Flex>
        )}

        <Flex
          direction={{ base: "column", lg: "row" }}
          gap={3}
          w="100%"
          align="stretch"
          h="100%"
          overflow="hidden"
          pointerEvents={isParsing ? "none" : "auto"}
        >
          {/* Left Side: PDF Document Preview */}
          <Box
            w={{ base: "100%", lg: "50%" }}
            h={{ base: "480px", lg: "100%" }}
            maxH={{ base: "480px", lg: "100%" }}
            flexShrink={0}
            position={{ base: "relative", lg: "sticky" }}
            top={0}
            alignSelf="flex-start"
            overflow="hidden"
          >
            <Box
              w="100%"
              h="100%"
              bg="#F8FAFC"
              borderRadius="md"
              border="1px solid #E2E8F0"
              shadow="xs"
              display="flex"
              flexDirection="column"
              overflow="hidden"
            >
              {selectedFile && (
                <Flex justify="space-between" align="center" px={3} py={1.5} bg="white" borderBottom="1px solid #E2E8F0">
                  <HStack spacing={2} align="center" minW="0" flex="1">
                    {draftFiles.length > 1 && (
                      <HStack spacing={1} bg="#F1F5F9" px={1.5} py="2px" borderRadius="md" flexShrink={0}>
                        <IconButton
                          size="xs"
                          h="18px"
                          w="18px"
                          minW="18px"
                          variant="ghost"
                          icon={<FiChevronLeft size={11} />}
                          aria-label="Previous file"
                          title="Previous file"
                          isDisabled={isParsing}
                          onClick={() => {
                            const prevIndex = (selectedFileIndex - 1 + draftFiles.length) % draftFiles.length;
                            setSelectedFileId(draftFiles[prevIndex].id);
                          }}
                        />
                        <Text fontSize="0.68rem" fontWeight="700" color="#334155" px={0.5}>
                          {selectedFileIndex + 1} of {draftFiles.length}
                        </Text>
                        <IconButton
                          size="xs"
                          h="18px"
                          w="18px"
                          minW="18px"
                          variant="ghost"
                          icon={<FiChevronRight size={11} />}
                          aria-label="Next file"
                          title="Next file"
                          isDisabled={isParsing}
                          onClick={() => {
                            const nextIndex = (selectedFileIndex + 1) % draftFiles.length;
                            setSelectedFileId(draftFiles[nextIndex].id);
                          }}
                        />
                      </HStack>
                    )}

                    <Box color="#275B9B" fontSize="1rem" flexShrink={0}>
                      <FiFileText />
                    </Box>
                    <Text fontWeight="600" fontSize="0.8rem" color="#2D3748" isTruncated maxW="190px">
                      {selectedFile.name}
                    </Text>
                    {fileDataMap[selectedFile.id]?.headerData?.challanNo && (
                      <Badge colorScheme="blue" fontSize="0.62rem" flexShrink={0}>
                        {fileDataMap[selectedFile.id]?.headerData?.challanNo}
                      </Badge>
                    )}
                  </HStack>

                  <HStack spacing={1} flexShrink={0}>
                    <IconButton
                      size="xs"
                      variant="ghost"
                      icon={<MdRotate90DegreesCw size={14} />}
                      aria-label="Rotate 90°"
                      title="Rotate 90°"
                      onClick={handleRotate}
                    />
                    <IconButton
                      size="xs"
                      variant="ghost"
                      icon={<FiMaximize2 />}
                      aria-label="Full View"
                      title="Open in New Tab"
                      onClick={handleFullView}
                    />
                    <IconButton
                      size="xs"
                      variant="ghost"
                      colorScheme="red"
                      icon={<FiTrash2 />}
                      aria-label="Remove File"
                      title="Remove this Challan"
                      onClick={() => handleRemoveFile(selectedFile.id)}
                    />
                  </HStack>
                </Flex>
              )}

              <Box
                flex="1"
                w="100%"
                overflow="hidden"
                position="relative"
                display="flex"
                alignItems="center"
                justifyContent="center"
              >
                {selectedFile?.url ? (
                  <Box
                    w="100%"
                    h="100%"
                    style={{
                      transform: previewRotation ? `rotate(${previewRotation}deg)` : undefined,
                      transformOrigin: "center center",
                      transition: "transform 0.2s ease",
                    }}
                  >
                    <iframe
                      src={`${selectedFile.url}#toolbar=0&navpanes=0`}
                      title="Challan PDF Preview"
                      width="100%"
                      height="100%"
                      style={{ border: "none" }}
                    />
                  </Box>
                ) : (
                  <VStack spacing={2} p={6} textAlign="center" color="gray.400">
                    <Box fontSize="2.5rem" color="gray.300">
                      <FiFileText />
                    </Box>
                    <Text fontSize="0.85rem" fontWeight="600" color="gray.600">
                      No Challan Preview Available
                    </Text>
                    <Text fontSize="0.75rem" color="gray.500" maxW="280px">
                      Upload or select a Delivery Challan PDF on the right to view its live document preview here.
                    </Text>
                  </VStack>
                )}
              </Box>
            </Box>
          </Box>

          {/* Right Side: Step 1, Step 2, Step 3 & Action Buttons */}
          <VStack
            flex="1"
            minW="0"
            spacing={3}
            align="stretch"
            h={{ base: "auto", lg: "100%" }}
            overflowY={{ base: "visible", lg: "auto" }}
            pr={{ base: 0, lg: 1 }}
            pb={8}
            sx={{
              scrollbarWidth: "thin",
              "&::-webkit-scrollbar": { width: "6px" },
              "&::-webkit-scrollbar-thumb": { background: "#CBD5E1", borderRadius: "4px" },
            }}
          >
            {/* Step 1 */}
            <SectionLayout>
              <Box w="100%" bg="white" borderRadius="md" border="1px solid #E2E8F0" p={2.5} shadow="xs">
                <Flex justify="space-between" align="center" mb={1.5} wrap="wrap" gap={2}>
                  <HStack spacing={2} align="center">
                    <Box color="#275B9B" fontSize="1rem">
                      <FiUploadCloud />
                    </Box>
                    <Text fontWeight="600" fontSize="0.82rem" color="#2D3748">
                      Step 1 — Upload Delivery Challan(s)
                    </Text>
                  </HStack>
                  <Text fontSize="0.65rem" color="gray.500">
                    Max {MAX_FILES} files
                  </Text>
                </Flex>
                <Divider mb={2} borderColor="#E2E8F0" />

                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,application/pdf"
                  style={{ display: "none" }}
                  onChange={handleFileChange}
                  disabled={draftFiles.length >= MAX_FILES}
                />

                <Box
                  border="1.5px dashed"
                  borderColor={draftFiles.length >= MAX_FILES ? "#E2E8F0" : "#CBD5E0"}
                  borderRadius="md"
                  py={1.5}
                  px={3}
                  textAlign="center"
                  cursor={draftFiles.length >= MAX_FILES ? "not-allowed" : "pointer"}
                  bg={draftFiles.length >= MAX_FILES ? "#F7FAFC" : "#FAFCFF"}
                  opacity={draftFiles.length >= MAX_FILES ? 0.6 : 1}
                  _hover={draftFiles.length >= MAX_FILES ? {} : { borderColor: "#275B9B", bg: "#F0F7FF" }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (draftFiles.length < MAX_FILES && !isParsing && e.dataTransfer?.files) {
                      handleFileChange({ target: { files: e.dataTransfer.files } });
                    }
                  }}
                  onClick={() => {
                    if (draftFiles.length < MAX_FILES) fileInputRef.current?.click();
                  }}
                  transition="all 0.2s"
                >
                  {isParsing ? (
                    <VStack spacing={1} py={1}>
                      <Spinner size="xs" color="#275B9B" thickness="2px" />
                      <Text fontSize="0.72rem" color="gray.600" fontWeight="500">
                        Reading delivery challan PDF...
                      </Text>
                    </VStack>
                  ) : (
                    <VStack spacing={0.5} py={0.5}>
                      <Box color="#275B9B" fontSize="1.15rem">
                        <FiUploadCloud />
                      </Box>
                      {draftFiles.length >= MAX_FILES ? (
                        <Text fontSize="0.74rem" color="gray.500" fontWeight="500">
                          Maximum {MAX_FILES} files reached for this entry
                        </Text>
                      ) : (
                        <Text fontSize="0.74rem" color="gray.700" fontWeight="500">
                          Drag and drop Delivery Challan file(s) here, or{" "}
                          <Text as="span" color="#275B9B" fontWeight="600" textDecoration="underline">
                            browse
                          </Text>
                        </Text>
                      )}
                      <Text fontSize="0.65rem" color="gray.500">
                        Only PDF delivery challans supported ({draftFiles.length}/{MAX_FILES} uploaded)
                      </Text>
                    </VStack>
                  )}
                </Box>
              </Box>
            </SectionLayout>

            {/* Step 2 */}
            <SectionLayout>
              <Box w="100%" bg="white" borderRadius="md" border="1px solid #E2E8F0" p={4} shadow="xs">
                <HStack spacing={2} mb={2} align="center">
                  <Box color="#275B9B" fontSize="1.1rem">
                    <FiFileText />
                  </Box>
                  <Text fontWeight="600" fontSize="0.85rem" color="#2D3748">
                    Step 2 — Key Challan Header
                  </Text>
                </HStack>
                <Divider mb={3} borderColor="#E2E8F0" />

                <VStack spacing={3} align="stretch">
                  <Flex direction={{ base: "column", md: "row" }} gap={3} w="100%" align="flex-start">
                    <FormControl isInvalid={!!errors.challanNo} w={{ base: "100%", md: "50%" }}>
                      <CustomFormLabel>Challan No</CustomFormLabel>
                      {/* Empty: the Delivery challan series gives the number when it is saved; typing off: read only */}
                      <CustomInput
                        placeholder={challanSeries?.next ? `Next from the series: ${challanSeries.next}` : "Given from the series when saved"}
                        value={challanTyped ? headerData.challanNo : ""}
                        isReadOnly={!challanTyped}
                        title={challanTyped ? "Leave empty to take the next number of the Delivery challan series" : "The challan number comes from the Delivery challan series"}
                        onChange={(e) => handleHeaderChange("challanNo", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                      {errors.challanNo && (
                        <FormErrorMessage fontSize="0.7rem">{errors.challanNo}</FormErrorMessage>
                      )}
                    </FormControl>

                    <FormControl isInvalid={!!errors.challanDate} w={{ base: "100%", md: "50%" }}>
                      <CustomFormLabel>
                        Challan Date <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>
                      <CustomInput
                        type="date"
                        value={headerData.challanDate}
                        onChange={(e) => handleHeaderChange("challanDate", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                      {errors.challanDate && (
                        <FormErrorMessage fontSize="0.7rem">{errors.challanDate}</FormErrorMessage>
                      )}
                    </FormControl>
                  </Flex>

                  {/* Beyond the over-delivery allowance: only for whoever may, with the reason */}
                  {challanSeries?.mayOverDeliver && (
                    <FormControl w="100%">
                      <CustomFormLabel>Over-delivery reason</CustomFormLabel>
                      <CustomInput
                        placeholder="Only when a line goes beyond the allowed % above its order"
                        value={headerData.overDeliveryReason || ""}
                        onChange={(e) => handleHeaderChange("overDeliveryReason", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>
                  )}

                  <Flex direction={{ base: "column", md: "row" }} gap={3} w="100%" align="flex-start">
                    <FormControl isInvalid={!!errors.client} w={{ base: "100%", md: "33.33%" }}>
                      <CustomFormLabel>
                        Client <Text as="span" color="red.500">*</Text>
                      </CustomFormLabel>
                      <CustomInput
                        placeholder="Client Name"
                        value={headerData.client}
                        onChange={(e) => handleHeaderChange("client", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                      {errors.client && <FormErrorMessage fontSize="0.7rem">{errors.client}</FormErrorMessage>}
                    </FormControl>

                    <FormControl w={{ base: "100%", md: "33.33%" }}>
                      <CustomFormLabel>PO No</CustomFormLabel>
                      <CustomInput
                        placeholder="Client PO Number"
                        value={headerData.poNo}
                        onChange={(e) => handleHeaderChange("poNo", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>

                    <FormControl w={{ base: "100%", md: "33.33%" }}>
                      <CustomFormLabel>Ship-to Address</CustomFormLabel>
                      <CustomInput
                        placeholder="Delivery / Consignee Address"
                        value={headerData.shipToAddress}
                        onChange={(e) => handleHeaderChange("shipToAddress", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>
                  </Flex>

                  <Flex direction={{ base: "column", md: "row" }} gap={3} w="100%" align="flex-start" wrap="wrap">
                    <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                      <CustomFormLabel>Transporter</CustomFormLabel>
                      <CustomInput
                        placeholder="Transport Company"
                        value={headerData.transporter}
                        onChange={(e) => handleHeaderChange("transporter", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>

                    <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                      <CustomFormLabel>LR / Docket No</CustomFormLabel>
                      <CustomInput
                        placeholder="Docket No"
                        value={headerData.lrDocketNo}
                        onChange={(e) => handleHeaderChange("lrDocketNo", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>

                    <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                      <CustomFormLabel>Vehicle No</CustomFormLabel>
                      <CustomInput
                        placeholder="e.g. GJ-01-XX-1234"
                        value={headerData.vehicleNo}
                        onChange={(e) => handleHeaderChange("vehicleNo", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>

                    <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                      <CustomFormLabel>E-Way Bill No</CustomFormLabel>
                      <CustomInput
                        placeholder="E-Way Bill Number"
                        value={headerData.eWayBillNo}
                        onChange={(e) => handleHeaderChange("eWayBillNo", e.target.value)}
                        style={{ height: "1.5rem", fontSize: "0.75rem" }}
                      />
                    </FormControl>
                  </Flex>
                </VStack>
              </Box>
            </SectionLayout>

            {/* Step 3 */}
            <SectionLayout>
              <Box w="100%" bg="white" borderRadius="md" border="1px solid #E2E8F0" p={4} shadow="xs">
                <Flex justify="space-between" align="center" mb={2} wrap="wrap" gap={2}>
                  <HStack spacing={2} align="center">
                    <Box color="#275B9B" fontSize="1.1rem">
                      <FiTruck />
                    </Box>
                    <Text fontWeight="600" fontSize="0.85rem" color="#2D3748">
                      Step 3 — Pick SOB Lines &amp; Qty
                    </Text>
                    {lines.length > 0 && (
                      <Badge colorScheme="blue" fontSize="0.7rem">
                        {lines.length} {lines.length === 1 ? "Item" : "Items"}
                      </Badge>
                    )}
                    {lines.length > 0 && (
                      <Badge
                        data-testid="dispatch-total"
                        colorScheme={qtyMismatch || parseWarnings.length > 0 ? "orange" : "green"}
                        title={[qtyMismatch ? "The dispatch quantity is not the total printed on the challan" : "", ...parseWarnings].filter(Boolean).join("\n") || undefined} fontSize="0.7rem">
                        Dispatch: {totalDispatchQty.toLocaleString("en-IN")}
                        {declaredTotalQty > 0 ? ` / Challan: ${declaredTotalQty.toLocaleString("en-IN")}` : ` / Ordered: ${totalOrderedQty.toLocaleString("en-IN")}`}
                      </Badge>
                    )}
                  </HStack>
                  <HStack spacing={2}>
                  <Button size="xs" h="1.5rem" fontSize="0.7rem" variant="outline" colorScheme="blue" isDisabled={isParsing} onClick={handleAddLine} data-testid="dispatch-add-line">
                    + Add line
                  </Button>
                  <Button
                    size="xs"
                    h="1.5rem"
                    fontSize="0.7rem"
                    variant="outline"
                    colorScheme="blue"
                    leftIcon={<FiRefreshCw />}
                    isLoading={isRematching}
                    isDisabled={isParsing || lines.length === 0}
                    onClick={() => handleRematch(selectedFileId)}
                    title="Match the lines with the SOBs again (the SOBs you picked are kept)"
                  >
                    Re-match SOBs
                  </Button>
                  </HStack>
                </Flex>
                <Divider mb={3} borderColor="#E2E8F0" />

                <TableContainer border="1px solid" borderColor="#E2E8F0" borderRadius="md">
                  {/* Fixed widths: every column, the quantity above all, in view without scrolling sideways */}
                  <Table size="sm" variant="simple" sx={{ tableLayout: "fixed", "th, td": { px: "5px", whiteSpace: "normal", wordBreak: "normal", overflowWrap: "normal", textTransform: "none", letterSpacing: "normal" } }}>
                    <Thead bg="#F7FAFC">
                      <Tr>
                        <Th fontSize="0.7rem" color="gray.600" py={2} w="4%">#</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} w="28%">SOB Line / Product</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} w="16%">Batch No</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} isNumeric w="12%">Ordered</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} isNumeric w="9%">Prev Disp</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} isNumeric w="12%">Balance</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} w="13%">Dispatch Qty *</Th>
                        <Th fontSize="0.7rem" color="gray.600" py={2} w="6%" aria-label="Delete" />
                      </Tr>
                    </Thead>
                    <Tbody>
                      {lines.length === 0 ? (
                        <Tr>
                          <Td colSpan={8} textAlign="center" py={8} color="gray.500">
                            <VStack spacing={1}>
                              <Text fontSize="0.78rem" color="gray.500">
                                No dispatch lines added yet.
                              </Text>
                              <Text fontSize="0.72rem" color="gray.400">
                                Upload a delivery challan PDF to extract dispatch items.
                              </Text>
                            </VStack>
                          </Td>
                        </Tr>
                      ) : (
                        lines.map((line, idx) => {
                          const { options: lineSobOptions, hasExactSingle, effectiveSobValue } =
                            getLineSobContext(line);
                          const currentSob = findSobIn(availableSobs, effectiveSobValue);
                          const sobBatches = namedBatchesOf(currentSob);
                          const hasOrdered = Number(line.ordered) > 0;
                          const uomLabel = String(line.uom || DEFAULT_UOM).toLowerCase();

                          return (
                            <Tr key={line.id} _hover={{ bg: "#F8FAFC" }}>
                              <Td fontSize="0.75rem" fontWeight="600" color="gray.500">
                                {idx + 1}
                              </Td>
                              <Td>
                                <VStack align="stretch" spacing={1}>
                                  {line.productName && (
                                    <Text fontSize="0.72rem" fontWeight="600" color="#1E1E2D" noOfLines={2} title={line.productName}>
                                      {line.productName}
                                    </Text>
                                  )}
                                  <CustomSelect
                                    placeholder={hasExactSingle ? undefined : "Select SOB..."}
                                    value={effectiveSobValue}
                                    onChange={(e) => handleSobChange(line.id, e.target.value)}
                                    size="xs"
                                    minW="0"
                                    menuMaxH="260px"
                                    isSearchable={true}
                                    style={{ height: "1.6rem", fontSize: "0.72rem" }}
                                  >
                                    {lineSobOptions.map((opt) => (
                                      <option key={opt.sobNo} value={opt.sobNo}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </CustomSelect>
                                </VStack>
                              </Td>
                              <Td>
                                <Box title={line.batchWarning || undefined} {...(line.batchWarning ? ORANGE : {})}>
                                {sobBatches.length > 0 ? (
                                  <CustomSelect
                                    placeholder="Select Batch"
                                    value={line.batchNo || ""}
                                    onChange={(e) => handleBatchChange(line.id, e.target.value)}
                                    size="xs"
                                    minW="0"
                                    menuMaxH="220px"
                                    style={{ height: "1.6rem", fontSize: "0.72rem" }}
                                  >
                                    {sobBatches.map((b, bIdx) => (
                                      <option key={b._id || `${b.batchName}_${bIdx}`} value={b.batchName}>
                                        {b.batchName}{" "}
                                        {getBatchQty(b)
                                          ? `(${getBatchQty(b).toLocaleString("en-IN")} ${uomLabel})`
                                          : ""}
                                      </option>
                                    ))}
                                    {line.batchNo && !sobBatches.some((b) => b.batchName === line.batchNo) && (
                                      <option value={line.batchNo}>{line.batchNo}</option>
                                    )}
                                  </CustomSelect>
                                ) : (
                                  <CustomInput
                                    placeholder="Batch No"
                                    value={line.batchNo || ""}
                                    onChange={(e) => handleBatchChange(line.id, e.target.value)}
                                    style={{ height: "1.6rem", fontSize: "0.72rem" }}
                                  />
                                )}
                                {(fgLots[String(line.sobLine || "").trim()] || []).length > 1 && (
                                  <CustomSelect
                                    aria-label="Finished goods lot"
                                    value={line.fgBatch || ""}
                                    onChange={(e) => handleLineChange(line.id, "fgBatch", e.target.value)}
                                    style={{ height: "1.4rem", fontSize: "0.7rem", marginTop: "4px" }}
                                  >
                                    <option value="">Any lot (oldest first)</option>
                                    {fgLots[String(line.sobLine || "").trim()].map((x) => (
                                      <option key={x.batch} value={x.batch}>{`${x.batch || "No batch"} · ${x.quantity}`}</option>
                                    ))}
                                  </CustomSelect>
                                )}
                                </Box>
                              </Td>
                              <Td isNumeric fontSize="0.75rem" color="gray.600">
                                {line.ordered || 0}
                              </Td>
                              <Td isNumeric fontSize="0.75rem" color="#275B9B" fontWeight="600">
                                {line.alreadyDisp || 0}
                              </Td>
                              <Td
                                isNumeric
                                fontSize="0.75rem"
                                fontWeight="600"
                                color={
                                  !hasOrdered
                                    ? "gray.400"
                                    : line.isOverrun
                                      ? "#8950FC"
                                      : Number(line.balance) === 0
                                        ? "green.600"
                                        : "orange.600"
                                }
                              >
                                {/* No ordered quantity (no SOB / batch not found): a "0" would look like
                                    "fully dispatched", so show a dash instead */}
                                {!hasOrdered ? (
                                  <Text title="No ordered quantity - select the SOB / batch">—</Text>
                                ) : (
                                  <VStack align="flex-end" spacing={0}>
                                    <Text>{line.isOverrun ? `+${line.balance}` : line.balance ?? 0}</Text>
                                    {line.isOverrun ? (
                                      <Badge colorScheme="purple" fontSize="0.6rem" px={1} py={0}>
                                        Completed (Extra)
                                      </Badge>
                                    ) : Number(line.alreadyDisp) >= Number(line.ordered) ? (
                                      <Badge colorScheme="green" fontSize="0.6rem" px={1} py={0}>
                                        Completed
                                      </Badge>
                                    ) : null}
                                  </VStack>
                                )}
                              </Td>
                              <Td>
                                <Box title={line.qtyWarning || undefined} {...(line.qtyWarning ? ORANGE : {})}>
                                  <CustomInput
                                    type="number"
                                    min="0"
                                    placeholder="Qty"
                                    value={line.dispatchQty || ""}
                                    onChange={(e) => handleLineChange(line.id, "dispatchQty", e.target.value)}
                                    style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                  />
                                  
                                </Box>
                              </Td>
                              <Td textAlign="center">
                                <IconButton
                                  size="xs"
                                  variant="ghost"
                                  colorScheme="red"
                                  icon={<FiTrash2 />}
                                  aria-label="Delete line"
                                  onClick={() => handleRemoveLine(line.id)}
                                />
                              </Td>
                            </Tr>
                          );
                        })
                      )}
                    </Tbody>
                  </Table>
                </TableContainer>
              </Box>
            </SectionLayout>

            {/* Action Buttons */}
            <ButtonsLayout>
              <CustomButton
                designType={1}
                onClick={handleSave}
                isLoading={isSaving}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Save
              </CustomButton>
              <CustomButton
                designType={3}
                onClick={() => navigate("/admin/dispatch")}
                style={{ height: "1.5rem", fontSize: "0.75rem" }}
              >
                Cancel
              </CustomButton>
            </ButtonsLayout>
          </VStack>
        </Flex>
      </Box>
    </>
  );
}
