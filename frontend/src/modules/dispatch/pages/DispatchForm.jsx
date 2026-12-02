import { useQuery } from "@tanstack/react-query";
//DispatchForm.jsx//

import { getToday } from "../../../utils/dateUtils";
import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { Helmet } from "react-helmet";
import { useNavigate } from "react-router-dom";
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
  SimpleGrid,
  Divider,
  Image,
  Spinner,
  Button,
} from "@chakra-ui/react";
import { useStyledToast as useToast } from "../../../hooks/useCustomToast";
import {
  FiPlus,
  FiTrash2,
  FiZoomIn,
  FiMaximize2,
  FiUploadCloud,
  FiFileText,
  FiTruck,
  FiPackage,
  FiCheckCircle,
  FiChevronLeft,
  FiChevronRight,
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
  checkProductWordsMatch,
  extractPackagingType,
  hasIncompatiblePackagingTypes,
  isBatchNameMatch,
  normalizeProductNameForMatch,
  extractSizeTokens,
  isWordMatch,
  PHARMA_PACKAGING_STOP_WORDS,
  extractDistinctBrandTokens,
  areBrandTokensMatching,
  extractPaperFormatTokens,
  setMasterVocabulary,
} from "../utils/pdfChallanParser";
import { useMasterData } from "../../../Admin/context/MasterDataContext";
import apiClient from "../../../api/client";
import { salesOrderBookingService, dispatchService, jobCardService, jobSheetService, orderReceivedService } from "../../../api/services";

export default function DispatchForm() {
  // Owner 2026-11-21: the challan reader leaves the masters' category and finish names out of brand matching
  const { get: masterGet } = useMasterData();
  useEffect(() => {
    setMasterVocabulary(["categories", "coatings", "laminations", "pestings", "bindings"].flatMap((k) => (masterGet(k) || []).map((x) => x?.name || x?.categoryName)));
  }, [masterGet]);
  const navigate = useNavigate();
  const toast = useToast();
  const fileInputRef = useRef(null);

  // Parsing state
  const [isParsing, setIsParsing] = useState(false);
  const [parsingProgress, setParsingProgress] = useState("");

  // Available SOBs from ERP for dynamic selection
  const [availableSobs, setAvailableSobs] = useState([]);
  const [isLoadingSobs, setIsLoadingSobs] = useState(false);

  const [existingDispatches, setExistingDispatches] = useState([]);

  const orDateMapRef = useRef(new Map());

  // The orders offered: those booked from the company's go-live day (setting dispatch.orders_from_date; owner 2026-11-22:
  // was a typed 1 Sep 2026 and SOB / OR number cut-offs); none set: every order
  const { data: formSettings } = useQuery({
    queryKey: ["order-form-settings"],
    queryFn: async ({ signal }) => (await apiClient.get("/inventory/settings/order-form", { signal }))?.data ?? null,
    staleTime: 10 * 60 * 1000,
    meta: { silent: true },
  });
  const ordersFrom = formSettings?.dispatchOrdersFrom ?? null;
  const CUTOFF_SEPT_1_2026 = useMemo(() => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ordersFrom || "");
    return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0).getTime() : null;
  }, [ordersFrom]);

  // Helper to parse dates supporting ISO, UTC, and DD/MM/YYYY formats
  const parseFlexibleDate = useCallback((val) => {
    if (!val) return null;
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    const dmyMatch = s.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})/);
    if (dmyMatch) {
      const day = parseInt(dmyMatch[1], 10);
      const month = parseInt(dmyMatch[2], 10) - 1;
      const year = parseInt(dmyMatch[3], 10);
      return new Date(year, month, day);
    }
    const ymdMatch = s.match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/);
    if (ymdMatch) {
      const year = parseInt(ymdMatch[1], 10);
      const month = parseInt(ymdMatch[2], 10) - 1;
      const day = parseInt(ymdMatch[3], 10);
      return new Date(year, month, day);
    }
    const d = new Date(s);
    return isNaN(d.getTime()) ? null : d;
  }, []);

  const isSobOnOrAfterSept1 = useCallback((sob) => {
    if (!sob) return false;

    const orderNo = sob.orderNo || sob.orderReceivedId?.orderNo || "";
    const cleanOrderNo = orderNo ? String(orderNo).trim().toUpperCase() : "";
    const cleanSobNo = sob.sobNo ? String(sob.sobNo).trim().toUpperCase() : "";


    const orId =
      (typeof sob.orderReceivedId === "object" ? sob.orderReceivedId?._id : sob.orderReceivedId) ||
      (typeof sob.orderReceived === "object" ? sob.orderReceived?._id : sob.orderReceived);

    // Strictly prioritize genuine booking/order dates (never createdAt database timestamp)
    const rawDate =
      sob.date ||
      sob.bookingDate ||
      sob.orderDate ||
      (cleanSobNo && orDateMapRef.current.get(cleanSobNo)) ||
      (cleanOrderNo && orDateMapRef.current.get(cleanOrderNo)) ||
      (orId && orDateMapRef.current.get(String(orId))) ||
      sob.orderReceivedId?.date ||
      sob.orderReceived?.date;

    // No go-live day set: every order is offered
    if (CUTOFF_SEPT_1_2026 === null) return true;
    if (!rawDate) return false;

    const parsed = parseFlexibleDate(rawDate);
    if (!parsed) return false;
    return parsed.getTime() >= CUTOFF_SEPT_1_2026;
  }, [parseFlexibleDate, CUTOFF_SEPT_1_2026]);

  useEffect(() => {
    let isMounted = true;
    const fetchSobs = async () => {
      setIsLoadingSobs(true);
      try {
        const [sobRes, dispRes, orRes] = await Promise.all([
          salesOrderBookingService.getAll({ limit: 5000 }).catch(() => ({})),
          dispatchService.getAll({ limit: 1000 }).catch(() => ({})),
          orderReceivedService.getAll({ limit: 5000 }).catch(() => ({})),
        ]);

        const extractDocs = (res) => {
          if (!res) return [];
          const d = res?.data;
          if (Array.isArray(d)) return d;
          if (Array.isArray(d?.data?.data)) return d.data.data;
          if (Array.isArray(d?.data?.docs)) return d.data.docs;
          if (Array.isArray(d?.data)) return d.data;
          if (Array.isArray(d?.docs)) return d.docs;
          if (Array.isArray(res?.docs)) return res.docs;
          return [];
        };

        const orDocs = extractDocs(orRes);
        orDateMapRef.current.clear();
        orDocs.forEach((item) => {
          const raw = item.date || item.orderDate;
          if (item._id && raw) orDateMapRef.current.set(String(item._id), raw);
          if (item.orderNo && raw) orDateMapRef.current.set(String(item.orderNo).trim().toUpperCase(), raw);
          if (item.sobNo && raw) orDateMapRef.current.set(String(item.sobNo).trim().toUpperCase(), raw);
        });

        const sobDocs = extractDocs(sobRes);
        if (isMounted) {
          setAvailableSobs(sobDocs.filter(isSobOnOrAfterSept1));
        }

        const dispDocs = extractDocs(dispRes);
        if (isMounted) {
          setExistingDispatches(dispDocs);
        }
      } catch (err) {
        console.warn("Could not fetch available SOBs/dispatches:", err);
      } finally {
        if (isMounted) {
          setIsLoadingSobs(false);
        }
      }
    };
    fetchSobs();
    return () => {
      isMounted = false;
    };
  }, []);

  // Helper to calculate total previously dispatched quantity for a product/batch
  const getPreviouslyDispatchedQty = (sobNo, batchNo, excludeChallanNo = null) => {
    if (!sobNo) return 0;
    const cleanSob = String(sobNo).trim().toLowerCase();
    const cleanBatch = batchNo ? String(batchNo).trim().toLowerCase() : "";

    let total = 0;
    existingDispatches.forEach((disp) => {
      if (
        excludeChallanNo &&
        (disp.challanNo || "").trim().toLowerCase() === String(excludeChallanNo).trim().toLowerCase()
      ) {
        return;
      }
      (disp.lines || []).forEach((line) => {
        const lSob = (line.sobNo || "").trim().toLowerCase();
        if (lSob !== cleanSob) return;

        if (cleanBatch && line.batchNo) {
          const lBatch = String(line.batchNo).trim().toLowerCase();
          if (lBatch === cleanBatch) {
            total += Number(line.dispatchQty) || 0;
          }
        } else {
          // A line kept with no batch is of an order not in batches: all of it went for this SOB (2026-11-26: a challan's
          // B.No. made the earlier 6,000 read "Prev Disp 0", balance 6,940 instead of 940)
          total += Number(line.dispatchQty) || 0;
        }
      });
    });
    return total;
  };

  // Uploaded draft files - starts empty with zero static data
  const [draftFiles, setDraftFiles] = useState([]);
  const [selectedFileId, setSelectedFileId] = useState(null);

  const selectedFile = useMemo(() => {
    return draftFiles.find((f) => f.id === selectedFileId) || null;
  }, [draftFiles, selectedFileId]);

  const selectedFileIndex = useMemo(() => {
    return draftFiles.findIndex((f) => f.id === selectedFileId);
  }, [draftFiles, selectedFileId]);

  // Document preview controls state
  const [previewRotation, setPreviewRotation] = useState(0);

  const handleRotate = () => {
    setPreviewRotation((prev) => (prev + 90) % 360);
  };

  const handleFullView = () => {
    if (selectedFile?.url) {
      window.open(selectedFile.url, "_blank");
    }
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
  });

  // State map storing parsed/edited data for each uploaded file ID: { [fileId]: { headerData, lines, boxesCount, grossWeight } }
  const [fileDataMap, setFileDataMap] = useState({});

  // Fallback state if user enters data without uploading any file
  const [manualData, setManualData] = useState(createEmptyFileData());

  const [errors, setErrors] = useState({});

  // Active data derived from the currently selected file or manual entry
  const activeData = useMemo(() => {
    if (selectedFileId && fileDataMap[selectedFileId]) {
      return fileDataMap[selectedFileId];
    }
    return manualData;
  }, [selectedFileId, fileDataMap, manualData]);

  const headerData = activeData.headerData;
  // The Delivery challan series (report 2026-12-01 item 16): the number it gives next (the challan's placeholder), whether a
  // number may still be typed (setting dispatch.challan_number_typed) and whether this user may go beyond the over-delivery allowance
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
      apiClient.get(`/dispatch/fg-lots?sobNo=${encodeURIComponent(sob)}`).then((res) => setFgLots((m) => ({ ...m, [sob]: res.data || [] }))).catch(() => setFgLots((m) => ({ ...m, [sob]: [] })));
    }
  }, [sobsOnLines]); // eslint-disable-line react-hooks/exhaustive-deps
  const boxesCount = activeData.boxesCount;
  const grossWeight = activeData.grossWeight;

  // Dynamic fetch when headerData.poNo changes or is populated from challan
  useEffect(() => {
    const rawPo = (headerData.poNo || "").trim();
    if (!rawPo) return;

    const poTokens = rawPo
      .split(/[,;\/\s]+/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p));

    if (poTokens.length === 0) return;

    let isMounted = true;
    const fetchByPo = async () => {
      try {
        const promises = [];
        poTokens.forEach((tok) => {
          promises.push(
            salesOrderBookingService
              .getAll({ search: tok, limit: 100 })
              .then((res) => res?.data?.data?.docs || res?.data?.docs || res?.data?.data || (Array.isArray(res?.data) ? res.data : []))
              .catch(() => []),
            jobCardService
              .getAll({ search: tok, limit: 100 })
              .then((res) => res?.data?.data?.docs || res?.data?.docs || res?.data?.data || (Array.isArray(res?.data) ? res.data : []))
              .catch(() => [])
          );
        });

        const results = await Promise.all(promises);
        if (!isMounted) return;

        const newSobs = [];
        results.forEach((docs) => {
          if (!Array.isArray(docs)) return;
          docs.forEach((item) => {
            if (item.sobNo && item.sobNo !== "-") {
              newSobs.push(item);
            }
            const details = Array.isArray(item.artWorkDetails) && item.artWorkDetails.length > 0
              ? item.artWorkDetails
              : Array.isArray(item.jobCardNo?.artWorkDetails) && item.jobCardNo.artWorkDetails.length > 0
              ? item.jobCardNo.artWorkDetails
              : [];
            details.forEach((d) => {
              if (d.sobNo && d.sobNo !== "-") {
                newSobs.push({
                  _id: `jc_sob_${d.sobNo}`,
                  sobNo: d.sobNo,
                  orderNo: d.orderNo || item.orderNo || "",
                  poNo: d.poNo || item.poNo || "",
                  client: { clientName: d.clientName || item.clientName || (typeof item.client === "object" ? item.client?.clientName : null) || "" },
                  clientName: d.clientName || item.clientName || (typeof item.client === "object" ? item.client?.clientName : null) || "",
                  productName: d.productName || "",
                  product: { productName: d.productName || "" },
                  batches: (d.artWorkBatches || []).map((b) => ({
                    batchName: b.batchName || "",
                    qty: Number(b.orderQty || b.productionQty || 0),
                  })),
                  totalQuantity: Number(d.orderQuantity || d.productionQty || 0),
                  createdAt: item.createdAt,
                  date: item.date || item.jobCardDate,
                });
              }
            });
          });
        });

        if (newSobs.length > 0) {
          const currentClientName = (headerData.client || "").trim();
          const filteredByClient = currentClientName
            ? newSobs.filter((s) => {
                const sClient = s.clientName || s.client?.clientName || (typeof s.client === "string" ? s.client : "");
                return !sClient || computeClientSimilarity(currentClientName, sClient);
              })
            : newSobs;

          // STRICT CUTOFF: Only SOBs on or after 1st September 2026
          const filteredNewSobs = filteredByClient.filter(isSobOnOrAfterSept1);

          if (filteredNewSobs.length > 0) {
            setAvailableSobs((prev) => {
              const map = new Map();
              (prev || []).filter(isSobOnOrAfterSept1).forEach((s) => {
                if (s.sobNo) map.set(s.sobNo, s);
              });
              filteredNewSobs.forEach((s) => {
                if (s.sobNo) map.set(s.sobNo, s);
              });
              return Array.from(map.values());
            });
          }
        }
      } catch (err) {
        console.warn("Could not fetch SOBs by PO:", err);
      }
    };

    fetchByPo();
    return () => {
      isMounted = false;
    };
  }, [headerData.poNo]);

  // Sort and prioritize SOBs matching current challan header (PO No and Client)
  const sortedSobsForDropdown = useMemo(() => {
    if (!availableSobs || availableSobs.length === 0) return [];

    const currentPo = (headerData.poNo || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");
    const currentClient = (headerData.client || "")
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "");

    const curTokens = (headerData.poNo || "")
      .split(/[,;\/\s]+/)
      .map((p) => p.toLowerCase().replace(/[^a-z0-9]/g, ""))
      .filter((p) => p && p.length >= 4 && !/^(?:po|pono)$/i.test(p));

    return [...availableSobs].sort((a, b) => {
      const aPo = (a.poNo || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const bPo = (b.poNo || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const aClient = (a.client?.clientName || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const bClient = (b.client?.clientName || "").toLowerCase().replace(/[^a-z0-9]/g, "");

      const aPoValid = aPo && aPo.length >= 4 && !/^(?:po|pono)$/i.test(aPo);
      const bPoValid = bPo && bPo.length >= 4 && !/^(?:po|pono)$/i.test(bPo);

      const aPoMatch =
        aPoValid && (
          curTokens.some((tok) => aPo === tok || aPo.includes(tok) || (tok.includes(aPo) && aPo.length >= 6)) ||
          (currentPo && (aPo === currentPo || aPo.includes(currentPo) || (currentPo.includes(aPo) && aPo.length >= 6)))
        )
          ? 1
          : 0;
      const bPoMatch =
        bPoValid && (
          curTokens.some((tok) => bPo === tok || bPo.includes(tok) || (tok.includes(bPo) && bPo.length >= 6)) ||
          (currentPo && (bPo === currentPo || bPo.includes(currentPo) || (currentPo.includes(bPo) && bPo.length >= 6)))
        )
          ? 1
          : 0;

      const aClientMatch = currentClient && aClient && (aClient.includes(currentClient) || currentClient.includes(bClient)) ? 1 : 0;
      const bClientMatch = currentClient && bClient && (bClient.includes(currentClient) || currentClient.includes(bClient)) ? 1 : 0;

      const aScore = aPoMatch * 3 + aClientMatch;
      const bScore = bPoMatch * 3 + bClientMatch;

      return bScore - aScore;
    });
  }, [availableSobs, headerData.poNo, headerData.client]);

  // Get filtered and prioritized SOBs for a specific line item:
  // - Prioritizes SOBs matching the challan PO number (headerData.poNo)
  // - Filters SOBs belonging to this client (headerData.client)
  // - Matches distinct brand words (excluding client name)
  const getSobsForLine = useCallback(
    (line) => {
      if (!availableSobs || availableSobs.length === 0) return [];

      const currentClient = (headerData.client || "").trim();
      const currentPo = (headerData.poNo || "").trim();
      const poTokens = currentPo
        .split(/[,;\/\s]+/)
        .map((p) => p.toLowerCase().replace(/[^a-z0-9]/g, ""))
        .filter((p) => p && p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p));

      // 1. Mandatory Client Isolation:
      // An SOB MUST belong to the client on the delivery challan.
      // Other clients (e.g. Talod Food Products vs a Pharma client) must NEVER enter the pool!
      let pool = availableSobs;
      if (currentClient) {
        const clientSobs = pool.filter((sob) => {
          const sobClient =
            sob.client?.clientName ||
            sob.clientName ||
            (typeof sob.client === "string" ? sob.client : "") ||
            "";
          if (!sobClient) return false;
          return computeClientSimilarity(currentClient, sobClient);
        });
        if (clientSobs.length > 0) {
          pool = clientSobs;
        }
      }

      // 2. Map SOBs and evaluate word similarity, packaging type, PO match, and nearby word relevance
      const linePackagingType = extractPackagingType(line.productName);
      const lineSizes = extractSizeTokens(line.productName);
      const lineBrandTokens = extractDistinctBrandTokens(line.productName, currentClient);

      const mapped = pool.map((sob) => {
        const sobProdName =
          sob.product?.productName ||
          sob.productName ||
          (Array.isArray(sob.products)
            ? sob.products.map((p) => p?.productName).filter(Boolean).join(" ")
            : "") ||
          "";

        const sobPackagingType = extractPackagingType(sobProdName);
        const packagingTypeMatches = Boolean(
          linePackagingType && sobPackagingType && linePackagingType === sobPackagingType
        );
        const packagingTypeConflicts = Boolean(
          hasIncompatiblePackagingTypes(line.productName, sobProdName)
        );

        const sobPo = (sob.poNo || "").toLowerCase().replace(/[^a-z0-9]/g, "");
        const poMatches = Boolean(
          poTokens.length > 0 &&
            sobPo &&
            poTokens.some((tok) => sobPo === tok || sobPo.includes(tok) || tok.includes(sobPo))
        );
        const poConflicts = Boolean(
          poTokens.length > 0 &&
            sobPo &&
            sobPo.length >= 4 &&
            !poMatches
        );

        const isSimilar =
          checkProductWordsMatch(line.productName, sobProdName, currentClient) &&
          !packagingTypeConflicts;
        const isCurrentlySelected = Boolean(line.sobLine && line.sobLine === sob.sobNo);

        // Shared brand tokens (genuine brand names only; volume/size tokens like 30ml are strictly excluded)
        const sobBrandTokens = extractDistinctBrandTokens(sobProdName, currentClient);

        let sharedWordCount = 0;
        lineBrandTokens.forEach((lw) => {
          if (sobBrandTokens.some((sw) => sw === lw || isWordMatch(lw, sw))) {
            sharedWordCount++;
          }
        });

        // Brand matching including compound tokens (e.g. ["madu", "vada"] vs ["meduvada"]) & transliteration
        if (areBrandTokensMatching(lineBrandTokens, sobBrandTokens)) {
          sharedWordCount = Math.max(sharedWordCount, 1);
        }

        // Calculate proximity / relevance score ("most related only")
        let relevanceScore = 0;
        if (isSimilar) relevanceScore += 1000;
        if (poMatches) relevanceScore += 200;
        if (isCurrentlySelected) relevanceScore += 500;
        relevanceScore += sharedWordCount * 100;

        // Packaging match ONLY adds score if the product actually shares brand words!
        if (sharedWordCount > 0 && packagingTypeMatches) {
          relevanceScore += 150;
        }

        // Size / strength match
        const sobSizes = extractSizeTokens(sobProdName);
        if (lineSizes.length > 0 && sobSizes.length > 0 && lineSizes.some((s) => sobSizes.includes(s))) {
          if (sharedWordCount > 0) relevanceScore += 150;
        }

        // Format specifier match or penalty (e.g. A/16, A/4)
        const lineFormats = extractPaperFormatTokens(line.productName);
        const sobFormats = extractPaperFormatTokens(sobProdName);
        if (lineFormats.length > 0 && sobFormats.length > 0) {
          if (lineFormats.some((f) => sobFormats.includes(f))) {
            relevanceScore += 250;
          } else {
            relevanceScore -= 500;
          }
        } else if (lineFormats.length === 0 && sobFormats.length > 0) {
          relevanceScore -= 200;
        }

        // Nearby quantity match bonus:
        let qtyDiff = Infinity;
        const lineQty = Number(line.dispatchQty) || 0;
        if (lineQty > 0) {
          const candidateQuantities = [Number(sob.totalQuantity) || 0];
          if (Array.isArray(sob.batches)) {
            sob.batches.forEach((b) => {
              const bQty = Number(b.qty || b.orderQty) || 0;
              if (bQty > 0) candidateQuantities.push(bQty);
            });
          }

          const validCandidateQtys = candidateQuantities.filter((q) => q > 0);
          if (validCandidateQtys.length > 0) {
            let closestQty = validCandidateQtys[0];
            validCandidateQtys.forEach((q) => {
              const diff = Math.abs(q - lineQty);
              if (diff < qtyDiff) {
                qtyDiff = diff;
                closestQty = q;
              }
            });

            const percentDiff = closestQty > 0 ? qtyDiff / closestQty : 1;
            if (qtyDiff === 0) {
              relevanceScore += 300; // Exact quantity match
            } else if (percentDiff <= 0.10) {
              relevanceScore += 200; // Within 10%
            } else if (percentDiff <= 0.25) {
              relevanceScore += 100; // Within 25%
            } else if (percentDiff <= 0.50) {
              relevanceScore += 50;  // Within 50%
            }
          }
        }

        return {
          sobNo: sob.sobNo,
          productName: sobProdName,
          label: sobProdName ? `${sob.sobNo} — ${sobProdName}` : sob.sobNo,
          isSimilar,
          poMatches,
          poConflicts,
          packagingTypeMatches,
          packagingTypeConflicts,
          relevanceScore,
          sharedWordCount,
          qtyDiff,
          isSelected: isCurrentlySelected,
          isDisabled: false,
        };
      });

      // Disqualify any SOB with incompatible packaging (Box vs Insert vs Label have ZERO connection!)
      const compatibleMapped = mapped.filter((m) => !m.packagingTypeConflicts);

      const hasProductName = Boolean(line.productName && line.productName.trim());
      const hasAnySimilar = compatibleMapped.some((m) => m.isSimilar);

      let filtered = [];
      if (!hasProductName) {
        filtered = compatibleMapped;
      } else {
        // STRICT: If not a genuine brand/product match (isSimilar), SHOW NOTHING ("dont show dummy")!
        filtered = compatibleMapped.filter((m) => m.isSimilar);
      }

      return filtered.sort((a, b) => {
        // 1. Current selected item always stays at top if present
        if (a.isSelected && !b.isSelected) return -1;
        if (!a.isSelected && b.isSelected) return 1;

        // 2. Sort by overall relevanceScore descending (highest word proximity + quantity match first)
        if (b.relevanceScore !== a.relevanceScore) {
          return b.relevanceScore - a.relevanceScore;
        }

        // 3. Similar match comes first
        if (a.isSimilar && !b.isSimilar) return -1;
        if (!a.isSimilar && b.isSimilar) return 1;

        // 4. Packaging type match
        if (a.packagingTypeMatches && !b.packagingTypeMatches) return -1;
        if (!a.packagingTypeMatches && b.packagingTypeMatches) return 1;

        // 5. PO match
        if (a.poMatches && !b.poMatches) return -1;
        if (!a.poMatches && b.poMatches) return 1;

        // 6. Closest quantity difference tie-breaker
        if (a.qtyDiff !== b.qtyDiff) {
          return (a.qtyDiff || Infinity) - (b.qtyDiff || Infinity);
        }

        return 0;
      });
    },
    [availableSobs, headerData.client, headerData.poNo]
  );

  // Helper to update active file or manual data
  const updateActiveData = (updater) => {
    if (selectedFileId) {
      setFileDataMap((prev) => {
        const current = prev[selectedFileId] || createEmptyFileData();
        return {
          ...prev,
          [selectedFileId]: updater(current),
        };
      });
    } else {
      setManualData((prev) => updater(prev));
    }
  };

  // Cleanup any assigned SOB that does not genuinely match the line's product
  useEffect(() => {
    if (!lines || lines.length === 0 || isLoadingSobs || availableSobs.length === 0) return;
    const hasInvalid = lines.some((l) => {
      if (!l.sobLine || l.sobLine === "-") return false;
      const opts = getSobsForLine(l);
      return !opts.some((o) => o.sobNo === l.sobLine && o.isSimilar);
    });
    if (!hasInvalid) return;

    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (!l.sobLine || l.sobLine === "-") return l;
        const opts = getSobsForLine(l);
        if (!opts.some((o) => o.sobNo === l.sobLine && o.isSimilar)) {
          return {
            ...l,
            sobLine: "",
            sobProductName: "",
            ordered: 0,
            balance: 0,
            alreadyDisp: 0,
            status: "Open",
          };
        }
        return l;
      }),
    }));
  }, [availableSobs, lines, isLoadingSobs, getSobsForLine]);

  // Automatically pre-select SOB when a line has exactly 1 matching candidate in the ERP
  useEffect(() => {
    if (!lines || lines.length === 0 || !availableSobs || availableSobs.length === 0) return;

    const unassignedWithSingleCandidate = lines.filter((l) => {
      if (l.sobLine && l.sobLine !== "-") return false;
      const opts = getSobsForLine(l);
      return opts.length === 1 && opts[0].isSimilar;
    });

    if (unassignedWithSingleCandidate.length === 0) return;

    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.sobLine && l.sobLine !== "-") return l;
        const opts = getSobsForLine(l);
        if (opts.length !== 1 || !opts[0].isSimilar) return l;

        const singleSobNo = opts[0].sobNo;
        const selectedSob = availableSobs.find((s) => s.sobNo === singleSobNo);
        if (!selectedSob) {
          return { ...l, sobLine: singleSobNo, source: "From SOB" };
        }

        const sobProdName =
          selectedSob.product?.productName ||
          selectedSob.productName ||
          "";
        const prodName = l.productName || sobProdName;
        const batches = Array.isArray(selectedSob.batches) ? selectedSob.batches : [];

        let newBatchNo = l.batchNo;
        let matchedBatch = batches.find((b) => isBatchNameMatch(b.batchName, l.batchNo));
        if (!matchedBatch && batches.length === 1) {
          matchedBatch = batches[0];
          newBatchNo = matchedBatch.batchName;
        }

        const orderedQty = matchedBatch
          ? (matchedBatch.qty || 0)
          : (selectedSob.totalQuantity || 0);

        const prevDisp = getPreviouslyDispatchedQty(selectedSob.sobNo, newBatchNo);
        const dispQty = Number(l.dispatchQty) || 0;
        const totalShipped = prevDisp + dispQty;
        const isOverrun = orderedQty > 0 && totalShipped > orderedQty;
        const balance = isOverrun ? totalShipped - orderedQty : Math.max(0, orderedQty - totalShipped);

        return {
          ...l,
          sobLine: singleSobNo,
          productName: prodName,
          sobProductName: sobProdName,
          batchNo: newBatchNo,
          ordered: orderedQty,
          alreadyDisp: prevDisp,
          balance: balance,
          isOverrun: isOverrun,
          source: "From SOB",
        };
      }),
    }));
  }, [lines, availableSobs, getSobsForLine]);

  // Handle header field change
  const handleHeaderChange = (field, value) => {
    updateActiveData((prev) => ({
      ...prev,
      headerData: {
        ...prev.headerData,
        [field]: value,
      },
    }));
    if (errors[field]) {
      setErrors((prev) => ({ ...prev, [field]: "" }));
    }
  };

  const MAX_FILES = 5;

  // Handle file uploads with multi-PDF parsing and ERP enrichment
  const handleFileChange = async (e) => {
    const rawSelectedFiles = Array.from(e.target.files || []);
    if (rawSelectedFiles.length === 0) return;

    // Filter strictly for PDF files
    const validPdfFiles = rawSelectedFiles.filter(
      (file) => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf")
    );
    const nonPdfFiles = rawSelectedFiles.filter(
      (file) => file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")
    );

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

    const files = validPdfFiles;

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
    const filesToAdd = files.slice(0, availableSlots);

    if (files.length > availableSlots) {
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

    // Instantly show the file in the draft list and activate its preview (< 50ms)
    setDraftFiles((prev) => [...prev, ...newFiles]);
    if (newFiles.length > 0) {
      setSelectedFileId(newFiles[0].id);
    }

    // Initialize blank file data structure immediately so UI is responsive
    const initialEntries = {};
    newFiles.forEach((f) => {
      initialEntries[f.id] = createEmptyFileData();
    });
    setFileDataMap((prev) => ({ ...prev, ...initialEntries }));

    const pdfFiles = newFiles.filter(
      (f) => f.type === "application/pdf" || f.name.toLowerCase().endsWith(".pdf")
    );

    if (pdfFiles.length > 0) {
      setIsParsing(true);
    }

    const updatedEntries = {};

    for (let i = 0; i < newFiles.length; i++) {
      const fileItem = newFiles[i];
      const isPdf = fileItem.type === "application/pdf" || fileItem.name.toLowerCase().endsWith(".pdf");

      if (isPdf) {
        setParsingProgress(`Parsing file ${i + 1} of ${pdfFiles.length}: ${fileItem.name}...`);
        try {
          const parsed = await parseChallanPdfFile(fileItem.rawFile);

          // Extract PO numbers from parsed header and query ERP specifically for them
          const rawPo = parsed.header?.poNo || "";
          const poTokens = rawPo
            .split(/[,;\/\s]+/)
            .map((p) => p.trim())
            .filter((p) => p.length >= 4 && !/^(?:po|pono|order|orderno)$/i.test(p));

          // Extract distinct product search keywords from all lines
          const productKeywords = [];
          (parsed.lines || []).forEach((line) => {
            const kws = extractProductSearchKeywords(line.productName);
            kws.forEach((kw) => {
              if (kw && kw.length >= 3 && !productKeywords.includes(kw)) {
                productKeywords.push(kw);
              }
            });
          });

          let targetedSobs = [];
          let targetedJobCards = [];

          // 1. Resolve Primary Client Token
          const rawClient = String(parsed.header?.client || "").trim();
          const cleanClient = rawClient
            .replace(/^(?:m[s\/]\.?|mr\.?|shree|shri|ms\.)\s*/i, "")
            .replace(/\b(?:private\s*limited|pvt\s*\.?\s*ltd|limited|ltd|llp|inc|corp)\b/gi, " ")
            .trim();
          const clientTokens = cleanClient.split(/\s+/).filter((w) => w.length >= 3);
          const primaryClientToken = clientTokens[0] || "";

          // 2. Fetch targeted orders for this Client and PO in 1 fast, parallel batch
          try {
            const fetchPromises = [];

            // Targeted query by Client Name (fetches client's active jobs & SOBs)
            if (primaryClientToken) {
              fetchPromises.push(
                jobSheetService
                  .getAll({ search: primaryClientToken, limit: 100 })
                  .then((res) => ({ type: "js", docs: res?.data?.data?.docs || res?.data?.docs || res?.data?.data || [] }))
                  .catch(() => ({ type: "js", docs: [] })),
                jobCardService
                  .getAll({ search: primaryClientToken, limit: 100 })
                  .then((res) => ({ type: "jc", docs: res?.data?.data?.docs || res?.data?.docs || res?.data?.data || [] }))
                  .catch(() => ({ type: "jc", docs: [] })),
                salesOrderBookingService
                  .getAll({ search: primaryClientToken, limit: 100 })
                  .then((res) => ({ type: "sob", docs: res?.data?.data?.docs || res?.data?.docs || res?.data?.data || [] }))
                  .catch(() => ({ type: "sob", docs: [] }))
              );
            }

            // Targeted query by PO Number (if present on challan)
            if (poTokens.length > 0) {
              const primaryPo = poTokens[0];
              fetchPromises.push(
                salesOrderBookingService
                  .getAll({ search: primaryPo, limit: 50 })
                  .then((res) => ({ type: "sob", docs: res?.data?.data?.docs || res?.data?.docs || res?.data?.data || [] }))
                  .catch(() => ({ type: "sob", docs: [] })),
                jobCardService
                  .getAll({ search: primaryPo, limit: 50 })
                  .then((res) => ({ type: "jc", docs: res?.data?.data?.docs || res?.data?.docs || res?.data?.data || [] }))
                  .catch(() => ({ type: "jc", docs: [] }))
              );
            }

            if (fetchPromises.length > 0) {
              const results = await Promise.all(fetchPromises);
              results.forEach((r) => {
                const docs = Array.isArray(r.docs) ? r.docs : [];
                if (r.type === "sob") targetedSobs.push(...docs);
                if (r.type === "jc" || r.type === "js") targetedJobCards.push(...docs);
              });
            }
          } catch (err) {
            console.warn("Could not query ERP for targeted client/PO:", err);
          }

          // 4. Fallback: If still no Job Cards found, fetch active Job Sheets & Job Cards
          if (targetedJobCards.length === 0) {
            try {
              const [activeJsRes, activeJcRes] = await Promise.all([
                jobSheetService
                  .getAll({ limit: 100 })
                  .then((res) => res?.data?.data?.docs || res?.data?.docs || res?.data?.data || (Array.isArray(res?.data) ? res.data : []))
                  .catch(() => []),
                jobCardService
                  .getAll({ limit: 100 })
                  .then((res) => res?.data?.data?.docs || res?.data?.docs || res?.data?.data || (Array.isArray(res?.data) ? res.data : []))
                  .catch(() => []),
              ]);
              targetedJobCards.push(...activeJsRes, ...activeJcRes);
            } catch (err) {
              console.warn("Could not query active Job Sheets / Cards:", err);
            }
          }

          // Combine with availableSobs and deduplicate by _id
          const combinedMap = new Map();
          (availableSobs || []).filter(isSobOnOrAfterSept1).forEach((s) => {
            if (s._id) combinedMap.set(String(s._id), s);
          });
          targetedSobs.filter(isSobOnOrAfterSept1).forEach((s) => {
            if (s._id) combinedMap.set(String(s._id), s);
          });

          const combinedSobList = Array.from(combinedMap.values()).filter(isSobOnOrAfterSept1);

          if (combinedSobList.length > 0) {
            setAvailableSobs(combinedSobList);
          }

          // Strictly filter Job Cards so only jobs whose SOB was booked on or after Sept 1, 2026 are considered
          const postSeptJobCards = (targetedJobCards || []).filter((jc) => {
            const details = Array.isArray(jc.artWorkDetails) && jc.artWorkDetails.length > 0
              ? jc.artWorkDetails
              : Array.isArray(jc.jobCardNo?.artWorkDetails) && jc.jobCardNo.artWorkDetails.length > 0
              ? jc.jobCardNo.artWorkDetails
              : [];
            return details.some((d) => d.sobNo && combinedSobList.some((s) => s.sobNo === d.sobNo));
          });

          let extractedLines = parsed.lines || [];
          if (combinedSobList.length > 0 || postSeptJobCards.length > 0) {
            extractedLines = enrichLinesWithErpData(extractedLines, combinedSobList, parsed.header, postSeptJobCards);
          }

          // Single candidate auto-assignment: If an extracted line still doesn't have an SOB selected,
          // but there is only 1 matching SOB in the ERP for that product and packaging type, auto-select it!
          extractedLines = extractedLines.map((l) => {
            if (l.sobLine && l.sobLine !== "-") return l;
            if (!l.productName || !l.productName.trim()) return l;

            const matchingCandidates = combinedSobList.filter((sob) => {
              const sobProdName =
                sob.product?.productName ||
                sob.productName ||
                (Array.isArray(sob.products) ? sob.products.map((p) => p?.productName).filter(Boolean).join(" ") : "") ||
                "";
              if (!sobProdName) return false;
              if (hasIncompatiblePackagingTypes(l.productName, sobProdName)) return false;
              const lFmt = extractPaperFormatTokens(l.productName);
              const sFmt = extractPaperFormatTokens(sobProdName);
              if (lFmt.length > 0 && sFmt.length > 0 && !lFmt.some((f) => sFmt.includes(f))) return false;
              if (lFmt.length === 0 && sFmt.length > 0) return false;
              return checkProductWordsMatch(l.productName, sobProdName, parsed.header?.client || "");
            });

            if (matchingCandidates.length === 1) {
              const singleSob = matchingCandidates[0];
              const batches = Array.isArray(singleSob.batches) ? singleSob.batches : [];
              const isWithoutBatch = /without|with\s*out|no\s*batch/i.test(l.batchNo || "");
              const matchedBatch =
                batches.find((b) => isBatchNameMatch(b.batchName, l.batchNo)) ||
                (!isWithoutBatch && batches.length === 1 ? batches[0] : null);

              const orderedQty = matchedBatch
                ? Number(matchedBatch.orderQty || matchedBatch.productionQty || matchedBatch.qty || 0)
                : Number(singleSob.totalQuantity || l.ordered || 0);

              const lineQty = Number(l.dispatchQty) || 0;

              return {
                ...l,
                sobLine: singleSob.sobNo,
                sobProductName: singleSob.product?.productName || singleSob.productName || "",
                batchNo: matchedBatch ? matchedBatch.batchName : (l.batchNo || ""),
                ordered: orderedQty,
                balance: Math.max(0, orderedQty - lineQty),
                source: "From SOB",
              };
            }

            return l;
          });

          // Calculate alreadyDisp and balance from existingDispatches for each parsed line
          extractedLines = extractedLines.map((l) => {
            const prevDisp = getPreviouslyDispatchedQty(l.sobLine, l.batchNo);
            const ord = Number(l.ordered) || 0;
            const disp = Number(l.dispatchQty) || 0;
            const totalShipped = prevDisp + disp;
            const isOverrun = ord > 0 && totalShipped > ord;
            const bal = isOverrun ? totalShipped - ord : Math.max(0, ord - totalShipped);
            const isAutoMatched = Boolean(l.sobLine && l.sobLine !== "-");
            return {
              ...l,
              isAutoMatched,
              alreadyDisp: prevDisp,
              balance: bal,
              isOverrun: isOverrun,
              status: isOverrun ? "Completed (Extra)" : bal === 0 && ord > 0 ? "Completed" : "Open",
            };
          });

          updatedEntries[fileItem.id] = {
            headerData: {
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
            },
            lines: extractedLines,
            boxesCount: parsed.boxesCount || 0,
            grossWeight: 0,
          };
        } catch (err) {
          console.error(`Error parsing ${fileItem.name}:`, err);
        }
      }
    }

    setIsParsing(false);
    setParsingProgress("");

    if (Object.keys(updatedEntries).length > 0) {
      setFileDataMap((prev) => ({ ...prev, ...updatedEntries }));
    }

    if (pdfFiles.length > 0) {
      toast({
        title: "Challan File(s) Processed",
        description: `Successfully processed ${pdfFiles.length} Delivery Challan file(s). Click on any file to view or edit its details.`,
        status: "success",
        duration: 3500,
        isClosable: true,
      });
    } else {
      toast({
        title: `${newFiles.length} file(s) attached`,
        status: "info",
        duration: 2500,
        isClosable: true,
      });
    }

    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  // Remove Draft File
  const handleRemoveFile = (fileId) => {
    setDraftFiles((prev) => {
      const remaining = prev.filter((f) => f.id !== fileId);
      if (selectedFileId === fileId) {
        setSelectedFileId(remaining.length > 0 ? remaining[0].id : null);
      }
      return remaining;
    });
    setFileDataMap((prev) => {
      const next = { ...prev };
      delete next[fileId];
      return next;
    });
    toast({
      title: "File removed",
      status: "info",
      duration: 2000,
      isClosable: true,
    });
  };

  // Dynamic SOB change handler
  const handleSobChange = (lineId, selectedSobNo) => {
    const selectedSob = availableSobs.find((s) => s.sobNo === selectedSobNo);

    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.id !== lineId) return l;

        if (!selectedSob) {
          return {
            ...l,
            sobLine: selectedSobNo,
          };
        }

        const sobProdName =
          selectedSob.product?.productName ||
          selectedSob.productName ||
          "";
        const prodName = l.productName || sobProdName;
        const batches = Array.isArray(selectedSob.batches) ? selectedSob.batches : [];

        // If SOB has batches, pick the first batch or retain existing if matching
        let newBatchNo = l.batchNo;
        let matchedBatch = batches.find((b) => b.batchName === l.batchNo);
        if (!matchedBatch && batches.length === 1) {
          matchedBatch = batches[0];
          newBatchNo = matchedBatch.batchName;
        }

        const orderedQty = matchedBatch
          ? (matchedBatch.qty || 0)
          : (selectedSob.totalQuantity || 0);

        const prevDisp = getPreviouslyDispatchedQty(selectedSob.sobNo, newBatchNo);
        const dispQty = Number(l.dispatchQty) || 0;
        const totalShipped = prevDisp + dispQty;
        const isOverrun = orderedQty > 0 && totalShipped > orderedQty;
        const balance = isOverrun ? totalShipped - orderedQty : Math.max(0, orderedQty - totalShipped);

        return {
          ...l,
          sobLine: selectedSob.sobNo,
          productName: prodName,
          sobProductName: sobProdName,
          batchNo: newBatchNo,
          ordered: orderedQty,
          alreadyDisp: prevDisp,
          balance: balance,
          isOverrun: isOverrun,
          source: "From SOB",
        };
      }),
    }));
  };

  // Dynamic Batch change handler
  const handleBatchChange = (lineId, newBatchName) => {
    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.id !== lineId) return l;

        const currentSob = availableSobs.find((s) => s.sobNo === l.sobLine);
        const batches = Array.isArray(currentSob?.batches) ? currentSob.batches : [];
        const matchedBatch = batches.find((b) => b.batchName === newBatchName);

        const orderedQty = matchedBatch
          ? (matchedBatch.qty || 0)
          : (currentSob?.totalQuantity || l.ordered || 0);

        const prevDisp = getPreviouslyDispatchedQty(l.sobLine, newBatchName);
        const dispQty = Number(l.dispatchQty) || 0;
        const totalShipped = prevDisp + dispQty;
        const isOverrun = orderedQty > 0 && totalShipped > orderedQty;
        const balance = isOverrun ? totalShipped - orderedQty : Math.max(0, orderedQty - totalShipped);

        return {
          ...l,
          batchNo: newBatchName,
          ordered: orderedQty,
          alreadyDisp: prevDisp,
          balance: balance,
          isOverrun: isOverrun,
        };
      }),
    }));
  };

  // Add Line
  const handleAddLine = () => {
    const newLine = {
      id: Date.now(),
      sobLine: "",
      batchNo: "",
      ordered: 0,
      alreadyDisp: 0,
      balance: 0,
      dispatchQty: 0,
      uom: "Pcs",
    };
    updateActiveData((prev) => ({
      ...prev,
      lines: [...prev.lines, newLine],
    }));
  };

  // Remove Line
  const handleRemoveLine = (id) => {
    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.filter((l) => l.id !== id),
    }));
  };

  // Update line field with auto balance calculation taking alreadyDisp and overrun into account
  const handleLineChange = (id, field, val) => {
    updateActiveData((prev) => ({
      ...prev,
      lines: prev.lines.map((l) => {
        if (l.id !== id) return l;
        const updated = { ...l, [field]: val };
        const already = Number(l.alreadyDisp) || 0;
        if (field === "dispatchQty") {
          const numVal = Number(val) || 0;
          const ord = Number(l.ordered) || 0;
          const totalShipped = already + numVal;
          if (ord > 0 && totalShipped > ord) {
            updated.balance = totalShipped - ord;
            updated.isOverrun = true;
          } else {
            updated.balance = Math.max(0, ord - totalShipped);
            updated.isOverrun = false;
          }
        } else if (field === "ordered") {
          const numVal = Number(val) || 0;
          const totalShipped = already + (Number(l.dispatchQty) || 0);
          if (numVal > 0 && totalShipped > numVal) {
            updated.balance = totalShipped - numVal;
            updated.isOverrun = true;
          } else {
            updated.balance = Math.max(0, numVal - totalShipped);
            updated.isOverrun = false;
          }
        }
        return updated;
      }),
    }));
  };

  // Totals calculations
  const totalQty = useMemo(() => {
    return lines.reduce((acc, l) => acc + (Number(l.dispatchQty) || 0), 0);
  }, [lines]);

  // Field source breakdown calculation
  const fieldSources = useMemo(() => {
    let fromChallan = 0;
    let fromSob = 0;
    let manual = 0;

    if (headerData.challanNo) fromChallan++;
    if (headerData.client) fromChallan++;
    if (headerData.poNo) fromChallan++;
    if (headerData.vehicleNo) fromChallan++;

    lines.forEach((l) => {
      if (l.source === "From SOB") {
        fromSob++;
      } else if (l.source === "From Challan") {
        fromChallan++;
      } else {
        manual++;
      }
    });

    return { fromChallan, fromSob, fromProductMaster: 0, manual };
  }, [headerData, lines]);

  // Validation before posting
  const validateForm = () => {
    const newErrors = {};
    // No challan number typed: the Delivery challan series gives it when the dispatch is saved
    if (!headerData.challanDate) {
      newErrors.challanDate = "Challan Date is required";
    }
    if (!headerData.client?.trim()) {
      newErrors.client = "Client is required";
    }
    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const [isSaving, setIsSaving] = useState(false);

  const handleSave = async () => {
    if (!validateForm()) {
      toast({
        title: "Required Fields Missing",
        description: "Please fill all required challan header details.",
        status: "warning",
        duration: 3000,
        isClosable: true,
      });
      return;
    }

    setIsSaving(true);
    try {
      // Determine what to save: if multiple files with valid challanNo exist, save all of them; otherwise save activeData
      const validDrafts = draftFiles
        .map((df) => fileDataMap[df.id])
        .filter((fd) => fd && fd.headerData?.client?.trim());

      const recordsToSave = validDrafts.length > 1 ? validDrafts : [activeData];

      // Check for duplicate challan numbers in the database first
      for (const item of recordsToSave) {
        const cNo = item.headerData.challanNo?.trim();
        if (cNo && challanTyped) {
          try {
            const checkRes = await dispatchService.getAll({ search: cNo, limit: 10 });
            const rawDocs =
              checkRes?.data?.data?.data ||
              checkRes?.data?.data?.docs ||
              checkRes?.data?.docs ||
              checkRes?.data?.data ||
              (Array.isArray(checkRes?.data) ? checkRes.data : []);
            const existingDocs = Array.isArray(rawDocs) ? rawDocs : [];
            const exactMatch = existingDocs.find(
              (d) => (d.challanNo || "").trim().toLowerCase() === cNo.toLowerCase()
            );
            if (exactMatch) {
              toast({
                title: "Duplicate Challan",
                description: `Delivery Challan "${cNo}" is already saved in the system. Duplicate dispatches cannot be created.`,
                status: "warning",
                duration: 4500,
                isClosable: true,
              });
              setIsSaving(false);
              return;
            }
          } catch (checkErr) {
            console.warn("Could not check duplicate challan:", checkErr);
          }
        }
      }

      let totalSavedCount = 0;
      const savedDispatchesList = [];
      // Each challan is saved on its own: what went and what was refused (with the server's reason) are said apart
      const failedChallans = [];

      for (const item of recordsToSave) {
        // Typing switched off: never sent (the series numbers it)
        const cNo = challanTyped ? item.headerData.challanNo?.trim() || "" : "";

        const linesToSave = [];

        (item.lines || []).forEach((l) => {
          const ord = Number(l.ordered) || 0;
          const disp = Number(l.dispatchQty) || 0;
          const already =
            l.alreadyDisp != null && !isNaN(Number(l.alreadyDisp)) && Number(l.alreadyDisp) > 0
              ? Number(l.alreadyDisp)
              : getPreviouslyDispatchedQty(l.sobLine, l.batchNo, cNo);

          // An order already fully dispatched may still send what it produced beyond it (Completed (Extra), or a
          // reopened order's new job): the server's dispatch check decides, never a guess here. A done line with
          // nothing typed for this challan is only left out
          if (ord > 0 && already >= ord && disp <= 0) return;
          const totalShipped = already + disp;
          let bal = 0;
          let lineStatus = "Open";

          if (ord > 0 && totalShipped > ord) {
            bal = totalShipped - ord;
            lineStatus = "Completed (Extra)";
          } else if (ord > 0 && totalShipped === ord && (disp > 0 || already > 0)) {
            bal = 0;
            lineStatus = "Completed";
          } else {
            bal = Math.max(0, ord - totalShipped);
            if (disp > 0 && bal > 0) {
              lineStatus = "Partial";
            } else if (bal === 0 && (disp > 0 || already > 0)) {
              lineStatus = "Completed";
            } else {
              lineStatus = "Open";
            }
          }

          const matchedSob = (availableSobs || []).find((s) => s.sobNo === l.sobLine);
          const officialProdName =
            l.sobProductName ||
            matchedSob?.product?.productName ||
            matchedSob?.productName ||
            (Array.isArray(matchedSob?.products) ? matchedSob.products[0]?.productName : "") ||
            l.productName ||
            "";

          linesToSave.push({
            sobNo: l.sobLine || "",
            productName: officialProdName,
            batchNo: l.batchNo || "",
            ordered: ord,
            produced: l.produced != null && !isNaN(Number(l.produced)) ? Number(l.produced) : null,
            alreadyDisp: already,
            balance: bal,
            dispatchQty: disp,
            fgBatch: l.fgBatch || "",
            uom: l.uom || "PCS",
            status: lineStatus,
            source: l.source || "",
          });
        });

        if (linesToSave.length === 0) {
          failedChallans.push({ challanNo: cNo || "(from the series)", reason: "it has nothing to send (its products are already dispatched and no quantity is typed)" });
          continue;
        }

        const payload = {
          challanNo: cNo,
          challanDate: item.headerData.challanDate || new Date().toISOString(),
          dispatchType: item.headerData.dispatchType || "standard",
          client: item.headerData.client?.trim(),
          poNo: item.headerData.poNo?.trim() || "",
          shipToAddress: item.headerData.shipToAddress?.trim() || "",
          transporter: item.headerData.transporter?.trim() || "",
          lrDocketNo: item.headerData.lrDocketNo?.trim() || "",
          vehicleNo: item.headerData.vehicleNo?.trim() || "",
          eWayBillNo: item.headerData.eWayBillNo?.trim() || "",
          boxesCount: Number(item.boxesCount) || 0,
          grossWeight: Number(item.grossWeight) || 0,
          // Beyond the over-delivery allowance: why (only for whoever holds dispatch_over_deliver)
          ...(item.headerData.overDeliveryReason?.trim() ? { overDeliveryReason: item.headerData.overDeliveryReason.trim() } : {}),
          lines: linesToSave,
        };

        let res;
        try {
          res = await dispatchService.create(payload);
        } catch (saveErr) {
          failedChallans.push({ challanNo: cNo || "(from the series)", reason: saveErr?.response?.data?.message || saveErr?.message || "it could not be saved" });
          continue;
        }
        const createdDoc = res?.data?.data || res?.data || payload;
        const mergedDoc = {
          ...payload,
          ...(createdDoc && typeof createdDoc === "object" ? createdDoc : {}),
          _id: createdDoc?._id || `temp_${Date.now()}_${totalSavedCount}`,
          createdAt: createdDoc?.createdAt || new Date().toISOString(),
          challanDate: payload.challanDate,
        };
        savedDispatchesList.push(mergedDoc);
        totalSavedCount++;
      }

      if (failedChallans.length > 0) {
        toast({
          title: failedChallans.length === 1 ? `Challan ${failedChallans[0].challanNo} not saved` : `${failedChallans.length} challans not saved`,
          description: `${failedChallans.map((f) => `${f.challanNo}: ${f.reason}`).join(". ")}${totalSavedCount > 0 ? `. Saved: ${savedDispatchesList.map((d) => d.challanNo).join(", ")}.` : ""}`,
          status: "error",
          duration: 10000,
          isClosable: true,
        });
      }
      if (totalSavedCount > 0) {
        toast({
          title: totalSavedCount === 1 ? "Challan Saved" : "Challans Saved",
          description: `Delivery Challan ${savedDispatchesList.map((d) => d.challanNo).join(", ")} saved and dispatched.`,
          status: "success",
          duration: 3500,
          isClosable: true,
        });
        // Some refused: the page stays with only those, to correct and save again (the saved ones are gone from it)
        if (failedChallans.length > 0) {
          const savedNos = savedDispatchesList.map((d) => String(d.challanNo || "").trim().toLowerCase());
          setDraftFiles((files) => files.filter((df) => !savedNos.includes(String(fileDataMap[df.id]?.headerData?.challanNo || "").trim().toLowerCase())));
        } else {
          navigate("/admin/dispatch", { state: { newlyCreatedDispatches: savedDispatchesList } });
        }
      }
    } catch (err) {
      console.error("Error saving dispatch record:", err);
      toast({
        title: "Failed to Save",
        description:
          err?.response?.data?.message ||
          err?.message ||
          "An error occurred while saving the dispatch.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setIsSaving(false);
    }
  };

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
          <Box
            position="absolute"
            top={0}
            left={0}
            right={0}
            bottom={0}
            bg="rgba(255, 255, 255, 0.45)"
            zIndex={1000}
            cursor="wait"
            pointerEvents="all"
          />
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
          {/* Left Side: Full Left Screen PDF Document Preview — Strictly Fixed / Stationary */}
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
              {/* Header with Title, File Pager < 1 of 2 >, and Document Controls */}
              {selectedFile && (
                <Flex justify="space-between" align="center" px={3} py={1.5} bg="white" borderBottom="1px solid #E2E8F0">
                  <HStack spacing={2} align="center" minW="0" flex="1">
                    {/* File Pager < 1 of 2 > */}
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

              {/* PDF Viewer Body */}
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

          {/* Right Side: Step 1, Step 2, Step 3 & Action Buttons (Scrolls Independently) */}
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
            {/* Step 1: Upload Delivery Challan(s) Card */}
            <SectionLayout>
              <Box
                w="100%"
                bg="white"
                borderRadius="md"
                border="1px solid #E2E8F0"
                p={2.5}
                shadow="xs"
              >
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
                    Max 5 files
                  </Text>
                </Flex>
                <Divider mb={2} borderColor="#E2E8F0" />

                {/* Hidden file input */}
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".pdf,application/pdf"
                  style={{ display: "none" }}
                  onChange={handleFileChange}
                  disabled={draftFiles.length >= MAX_FILES}
                />

                {/* Drag and Drop Zone */}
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
                  _hover={
                    draftFiles.length >= MAX_FILES
                      ? {}
                      : { borderColor: "#275B9B", bg: "#F0F7FF" }
                  }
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
                    if (draftFiles.length < MAX_FILES) {
                      fileInputRef.current?.click();
                    }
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
                          <Text
                            as="span"
                            color="#275B9B"
                            fontWeight="600"
                            textDecoration="underline"
                          >
                            browse
                          </Text>
                        </Text>
                      )}
                      <Text fontSize="0.65rem" color="gray.500">
                        Only PDF delivery challans supported ({draftFiles.length}/5 uploaded)
                      </Text>
                    </VStack>
                  )}
                </Box>

                {/* Upload box ends cleanly with no attached files list here */}
              </Box>
            </SectionLayout>

            {/* Step 2: Key Challan Header */}
            <SectionLayout>
                <Box
                  w="100%"
                  bg="white"
                  borderRadius="md"
                  border="1px solid #E2E8F0"
                  p={4}
                  shadow="xs"
                >
                  <HStack spacing={2} mb={2} align="center">
                    <Box color="#275B9B" fontSize="1.1rem">
                      <FiFileText />
                    </Box>
                    <Text fontWeight="600" fontSize="0.85rem" color="#2D3748">
                      Step 2 — Key Challan Header
                    </Text>
                  </HStack>
                  <Divider mb={3} borderColor="#E2E8F0" />

                  {/* Header Form Grid */}
                  <VStack spacing={3} align="stretch">
                    {/* Row 1: Challan No, Challan Date */}
                    <Flex
                      direction={{ base: "column", md: "row" }}
                      gap={3}
                      w="100%"
                      align="flex-start"
                    >
                      <FormControl
                        isInvalid={!!errors.challanNo}
                        w={{ base: "100%", md: "50%" }}
                      >
                        <CustomFormLabel>
                          Challan No
                        </CustomFormLabel>
                        {/* Empty: the Delivery challan series gives the number when it is saved; typing off: read only */}
                        <CustomInput
                          placeholder={challanSeries?.next ? `Next from the series: ${challanSeries.next}` : "Given from the series when saved"}
                          value={challanTyped ? headerData.challanNo : ""}
                          isReadOnly={!challanTyped}
                          title={challanTyped ? "Leave empty to take the next number of the Delivery challan series" : "The challan number comes from the Delivery challan series"}
                          onChange={(e) =>
                            handleHeaderChange("challanNo", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.challanNo && (
                          <FormErrorMessage fontSize="0.7rem">
                            {errors.challanNo}
                          </FormErrorMessage>
                        )}
                      </FormControl>

                      <FormControl
                        isInvalid={!!errors.challanDate}
                        w={{ base: "100%", md: "50%" }}
                      >
                        <CustomFormLabel>
                          Challan Date <Text as="span" color="red.500">*</Text>
                        </CustomFormLabel>
                        <CustomInput
                          type="date"
                          value={headerData.challanDate}
                          onChange={(e) =>
                            handleHeaderChange("challanDate", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.challanDate && (
                          <FormErrorMessage fontSize="0.7rem">
                            {errors.challanDate}
                          </FormErrorMessage>
                        )}
                      </FormControl>
                    </Flex>

                    {/* Beyond the over-delivery allowance: only for whoever holds dispatch_over_deliver, with the reason */}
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

                    {/* Row 2: Client Name, PO No, Ship-to Address */}
                    <Flex
                      direction={{ base: "column", md: "row" }}
                      gap={3}
                      w="100%"
                      align="flex-start"
                    >
                      <FormControl
                        isInvalid={!!errors.client}
                        w={{ base: "100%", md: "33.33%" }}
                      >
                        <CustomFormLabel>
                          Client <Text as="span" color="red.500">*</Text>
                        </CustomFormLabel>
                        <CustomInput
                          placeholder="Client Name"
                          value={headerData.client}
                          onChange={(e) =>
                            handleHeaderChange("client", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                        {errors.client && (
                          <FormErrorMessage fontSize="0.7rem">
                            {errors.client}
                          </FormErrorMessage>
                        )}
                      </FormControl>

                      <FormControl w={{ base: "100%", md: "33.33%" }}>
                        <CustomFormLabel>PO No</CustomFormLabel>
                        <CustomInput
                          placeholder="Client PO Number"
                          value={headerData.poNo}
                          onChange={(e) =>
                            handleHeaderChange("poNo", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>

                      <FormControl w={{ base: "100%", md: "33.33%" }}>
                        <CustomFormLabel>Ship-to Address</CustomFormLabel>
                        <CustomInput
                          placeholder="Delivery / Consignee Address"
                          value={headerData.shipToAddress}
                          onChange={(e) =>
                            handleHeaderChange("shipToAddress", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>
                    </Flex>

                    {/* Row 3: Transporter, LR/Docket No, Vehicle No, E-Way Bill No */}
                    <Flex
                      direction={{ base: "column", md: "row" }}
                      gap={3}
                      w="100%"
                      align="flex-start"
                      wrap="wrap"
                    >
                      <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                        <CustomFormLabel>Transporter</CustomFormLabel>
                        <CustomInput
                          placeholder="Transport Company"
                          value={headerData.transporter}
                          onChange={(e) =>
                            handleHeaderChange("transporter", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>

                      <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                        <CustomFormLabel>LR / Docket No</CustomFormLabel>
                        <CustomInput
                          placeholder="Docket No"
                          value={headerData.lrDocketNo}
                          onChange={(e) =>
                            handleHeaderChange("lrDocketNo", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>

                      <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                        <CustomFormLabel>Vehicle No</CustomFormLabel>
                        <CustomInput
                          placeholder="e.g. GJ-01-XX-1234"
                          value={headerData.vehicleNo}
                          onChange={(e) =>
                            handleHeaderChange("vehicleNo", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>

                      <FormControl w={{ base: "100%", md: "calc(50% - 6px)", xl: "calc(25% - 9px)" }}>
                        <CustomFormLabel>E-Way Bill No</CustomFormLabel>
                        <CustomInput
                          placeholder="E-Way Bill Number"
                          value={headerData.eWayBillNo}
                          onChange={(e) =>
                            handleHeaderChange("eWayBillNo", e.target.value)
                          }
                          style={{ height: "1.5rem", fontSize: "0.75rem" }}
                        />
                      </FormControl>
                    </Flex>
                  </VStack>
                </Box>
              </SectionLayout>

              {/* Step 3: Dispatch Lines Card */}
              <SectionLayout>
            <Box
              w="100%"
              bg="white"
              borderRadius="md"
              border="1px solid #E2E8F0"
              p={4}
              shadow="xs"
            >
              <Flex justify="space-between" align="center" mb={2}>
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
                    </HStack>
                  </Flex>
                  <Divider mb={3} borderColor="#E2E8F0" />

                  {/* Lines Table */}
                  <TableContainer
                    border="1px solid"
                    borderColor="#E2E8F0"
                    borderRadius="md"
                  >
                    <Table size="sm" variant="simple">
                      <Thead bg="#F7FAFC">
                        <Tr>
                          <Th fontSize="0.7rem" color="gray.600" py={2} w="6%">
                            #
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} w="32%">
                            SOB Line / Product
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} w="18%">
                            Batch No
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} isNumeric w="11%">
                            Ordered
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} isNumeric w="10%">
                            Prev Disp
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} isNumeric w="11%">
                            Balance
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} w="12%">
                            Dispatch Qty *
                          </Th>
                          <Th fontSize="0.7rem" color="gray.600" py={2} w="8%">
                            Action
                          </Th>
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
                          lines.map((line, idx) => (
                            <Tr key={line.id} _hover={{ bg: "#F8FAFC" }}>
                              <Td fontSize="0.75rem" fontWeight="600" color="gray.500">
                                {idx + 1}
                              </Td>
                              <Td>
                                <VStack align="stretch" spacing={1}>
                                  {line.productName && (
                                    <Text
                                      fontSize="0.72rem"
                                      fontWeight="600"
                                      color="#1E1E2D"
                                      noOfLines={1}
                                    >
                                      {line.productName}
                                    </Text>
                                  )}
                                  {(() => {
                                    const lineSobOptions = getSobsForLine(line);
                                    const hasExactSingle = lineSobOptions.length === 1 && lineSobOptions[0].isSimilar;
                                    const singleSobNo = hasExactSingle ? lineSobOptions[0].sobNo : "";
                                    const isCurrentValid = Boolean(
                                      line.sobLine && lineSobOptions.some((o) => o.sobNo === line.sobLine && o.isSimilar)
                                    );
                                    const effectiveSobValue = isCurrentValid ? line.sobLine : singleSobNo;

                                    return (
                                      <CustomSelect
                                        placeholder={hasExactSingle ? undefined : "Select SOB..."}
                                        value={effectiveSobValue}
                                        onChange={(e) => handleSobChange(line.id, e.target.value)}
                                        size="xs"
                                        minW="320px"
                                        menuMaxH="260px"
                                        isSearchable={true}
                                        style={{ height: "1.6rem", fontSize: "0.72rem" }}
                                      >
                                        {lineSobOptions.map((opt) => (
                                          <option
                                            key={opt.sobNo}
                                            value={opt.sobNo}
                                          >
                                            {opt.label}
                                          </option>
                                        ))}
                                      </CustomSelect>
                                    );
                                  })()}
                                </VStack>
                              </Td>
                              <Td>
                                {(() => {
                                  const lineOpts = getSobsForLine(line);
                                  const hasExactSingle = lineOpts.length === 1 && lineOpts[0].isSimilar;
                                  const isCurrentValid = Boolean(
                                    line.sobLine && lineOpts.some((o) => o.sobNo === line.sobLine && o.isSimilar)
                                  );
                                  const effectiveSob = isCurrentValid ? line.sobLine : (hasExactSingle ? lineOpts[0].sobNo : "");
                                  const currentSob = availableSobs.find((s) => s.sobNo === effectiveSob);
                                  const sobBatches = Array.isArray(currentSob?.batches) ? currentSob.batches : [];

                                  if (sobBatches.length > 0) {
                                    return (
                                      <CustomSelect
                                        placeholder="Select Batch"
                                        value={line.batchNo || ""}
                                        onChange={(e) => handleBatchChange(line.id, e.target.value)}
                                        size="xs"
                                        minW="160px"
                                        menuMaxH="220px"
                                        style={{ height: "1.6rem", fontSize: "0.72rem" }}
                                      >
                                        {sobBatches.map((b, bIdx) => (
                                          <option key={b._id || `${b.batchName}_${bIdx}`} value={b.batchName}>
                                            {b.batchName} {b.qty ? `(${b.qty.toLocaleString("en-IN")} pcs)` : ""}
                                          </option>
                                        ))}
                                        {line.batchNo && !sobBatches.some((b) => b.batchName === line.batchNo) && (
                                          <option value={line.batchNo}>{line.batchNo}</option>
                                        )}
                                      </CustomSelect>
                                    );
                                  }

                                  return (
                                    <CustomInput
                                      placeholder="Batch No"
                                      value={line.batchNo || ""}
                                      onChange={(e) => handleBatchChange(line.id, e.target.value)}
                                      style={{ height: "1.6rem", fontSize: "0.72rem" }}
                                    />
                                  );
                                })()}
                              </Td>
                              <Td isNumeric fontSize="0.75rem" color="gray.600">
                                {line.ordered || 0}
                              </Td>
                              <Td isNumeric fontSize="0.75rem" color="#275B9B" fontWeight="600">
                                {line.alreadyDisp || 0}
                              </Td>
                              <Td isNumeric fontSize="0.75rem" fontWeight="600" color={line.isOverrun ? "#8950FC" : Number(line.balance) === 0 ? "green.600" : "orange.600"}>
                                <VStack align="flex-end" spacing={0}>
                                  <Text>{line.isOverrun ? `+${line.balance}` : (line.balance ?? 0)}</Text>
                                  {Number(line.alreadyDisp) > 0 && (
                                    <Text fontSize="0.65rem" color="gray.500" fontWeight="normal">
                                      (Prev: {line.alreadyDisp})
                                    </Text>
                                  )}
                                  {line.isOverrun ? (
                                    <Badge colorScheme="purple" fontSize="0.6rem" px={1} py={0}>
                                      Completed (Extra)
                                    </Badge>
                                  ) : Number(line.ordered) > 0 && Number(line.alreadyDisp) >= Number(line.ordered) ? (
                                    <Badge colorScheme="green" fontSize="0.6rem" px={1} py={0}>
                                      Completed
                                    </Badge>
                                  ) : null}
                                </VStack>
                              </Td>
                              <Td>
                                <CustomInput
                                  type="number"
                                  min="0"
                                  placeholder="Qty"
                                  value={line.dispatchQty || ""}
                                  onChange={(e) =>
                                    handleLineChange(line.id, "dispatchQty", e.target.value)
                                  }
                                  style={{ height: "1.5rem", fontSize: "0.75rem" }}
                                />
                                {(fgLots[String(line.sobLine || "").trim()] || []).length > 1 && (
                                  <CustomSelect aria-label="Finished goods lot" value={line.fgBatch || ""} onChange={(e) => handleLineChange(line.id, "fgBatch", e.target.value)}
                                    style={{ height: "1.4rem", fontSize: "0.7rem", marginTop: "4px" }}>
                                    <option value="">Any lot (oldest first)</option>
                                    {fgLots[String(line.sobLine || "").trim()].map((x) => <option key={x.batch} value={x.batch}>{`${x.batch || "No batch"} · ${x.quantity}`}</option>)}
                                  </CustomSelect>
                                )}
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
                          ))
                        )}
                      </Tbody>
                    </Table>
                  </TableContainer>
                </Box>
              </SectionLayout>

          {/* Action Buttons Footer */}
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
