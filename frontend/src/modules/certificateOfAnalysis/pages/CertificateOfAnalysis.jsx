import React, { useState, useEffect, useMemo, useCallback } from "react";
import { Helmet } from "react-helmet";
import {
  Box,
  Flex,
  Image,
  VStack,
  HStack,
  Text,
  Input,
  InputGroup,
  InputLeftElement,
  Icon,
  Select,
  Checkbox,
  Spinner,
  Center,
  Button,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  Table,
  Tbody,
  Tr,
  Td,
  Tooltip,
  useDisclosure,
  useToast,
} from "@chakra-ui/react";
import { BiSearchAlt } from "react-icons/bi";
import { FiDownload } from "react-icons/fi";
import { pdf as renderPdf } from "@react-pdf/renderer";
import TableComponent from "../../../Admin/components/TableComponent";
import Pagination from "../../../Admin/components/Pagination";
import CustomIconButton from "../../../shared/components/forms/CustomIconButton";
import { certificateOfAnalysisService } from "../../../api/services";
import CertificateOfAnalysisPDF from "../components/CertificateOfAnalysisPDF";
import useCompanyProfile from "../../../hooks/useCompanyProfile";
import { usePermission } from "../../../hooks/usePermission";
import {
  COA_SPEC_ROWS,
  buildCoaPageHeader,
  chunkCoaPages,
  coaLetterhead,
  formatDisplayDate,
  hasCoaSpecValue,
} from "../utils/coaHelpers";

const cellBorder = "1px solid #CBD5E0";

/** The old team's paths of an API answer: { data: { data: [...] } }, { data: [...] } or [...] */
const listOf = (res) => {
  const payload = res?.data ?? res;
  const rows = payload?.data ?? payload?.docs ?? payload;
  return Array.isArray(rows) ? rows : [];
};

/** A certificate's own: one per dispatch, SOB, product and batch (made before it goes: no dispatch) */
const keyOf = (o) =>
  [o.dispatchId, o.sobNo, o.productName || o.product, o.batchNo]
    .map((v) => {
      const s = String(v || "").trim().toLowerCase();
      return s === "-" ? "" : s;
    })
    .join("|");

const coaTableSx = {
  borderCollapse: "collapse",
  "td, th": {
    py: "4px !important",
    px: "8px !important",
    lineHeight: "1.25 !important",
    verticalAlign: "middle !important",
    height: "auto !important",
  },
};

export default function CertificateOfAnalysis() {
  const [selectedRows, setSelectedRows] = useState([]);
  const [selectedClient, setSelectedClient] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  const [rows, setRows] = useState([]);
  const [clientOptions, setClientOptions] = useState([]);
  const [totalDocs, setTotalDocs] = useState(0);
  const [lastPage, setLastPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);

  const toast = useToast({ position: "top-right" });
  // Our company's letterhead (owner 2026-11-21: never an address or email typed here)
  const company = useCompanyProfile();
  const letterhead = coaLetterhead(company);
  // Rights, never role names: making one (coa_create), changing a saved one (coa_update)
  const { hasPermission } = usePermission();
  const canCreate = hasPermission("coa_create");
  const canUpdate = hasPermission("coa_update");
  const canSave = canCreate || canUpdate;
  const { isOpen, onOpen, onClose } = useDisclosure();
  const [coaItems, setCoaItems] = useState([]);
  const [coaLoading, setCoaLoading] = useState(false);
  const [downloadingModalPdf, setDownloadingModalPdf] = useState(false);
  const [downloadingRowId, setDownloadingRowId] = useState(null);

  const {
    isOpen: isCreateOpen,
    onOpen: onCreateOpen,
    onClose: onCreateClose,
  } = useDisclosure();
  const [sobOptions, setSobOptions] = useState([]);
  const [sobLoading, setSobLoading] = useState(false);
  const [sobSearch, setSobSearch] = useState("");
  const [selectedCreateClient, setSelectedCreateClient] = useState("");
  const [selectedSobNos, setSelectedSobNos] = useState([]);

  const coaPages = useMemo(() => chunkCoaPages(coaItems, 2), [coaItems]);

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (trimmed === debouncedSearch) return;
    const timer = setTimeout(() => {
      setPage(1);
      setDebouncedSearch(trimmed);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, debouncedSearch]);

  useEffect(() => {
    let isMounted = true;
    const fetchDispatchedProducts = async () => {
      setIsLoading(true);
      try {
        const params = {
          page,
          limit,
          client: selectedClient,
          status: selectedStatus,
          search: debouncedSearch,
        };
        const [res, coaRes] = await Promise.all([
          certificateOfAnalysisService.getDispatchedProducts(params),
          certificateOfAnalysisService.getAll({ limit: 5000, sort: "-createdAt" }).catch(() => ({})),
        ]);
        const payload = res?.data || res || {};
        const list = Array.isArray(payload.data) ? payload.data : [];
        const coaPayload = coaRes?.data || coaRes || {};
        const savedCoasRaw =
          coaPayload?.data ||
          coaPayload?.docs ||
          (Array.isArray(coaPayload) ? coaPayload : []);
        const savedCoasAll = (Array.isArray(savedCoasRaw) ? savedCoasRaw : []).map((c) => ({
          ...c,
          status: c.status === 1 || c.status === "1" ? "Completed" : c.status || "Completed",
        }));
        const q = debouncedSearch.trim().toLowerCase();
        const savedCoas = savedCoasAll.filter((c) => {
          if (selectedClient !== "all" && c.client !== selectedClient) return false;
          if (selectedStatus !== "all") {
            const normStatus = (s) => {
              const v = String(s || "").trim().toLowerCase();
              return v === "complete" || v === "completed" ? "completed" : v;
            };
            if (normStatus(c.status) !== normStatus(selectedStatus)) return false;
          }
          if (!q) return true;
          return [c.challanNo, c.sobNo, c.poNo, c.client, c.productName, c.batchNo]
            .some((v) => String(v || "").toLowerCase().includes(q));
        });

        const savedKeys = new Set(savedCoas.map(keyOf));
        const dedupedList = list.filter((item) => !savedKeys.has(keyOf(item)));

        const pagination = payload.pagination || {};
        const clients = Array.isArray(payload.clients) ? payload.clients : [];

        if (!isMounted) return;
        setRows(page === 1 ? [...savedCoas, ...dedupedList] : dedupedList);
        setClientOptions(clients);
        setTotalDocs((Number(pagination.total) || 0) + savedCoas.length);
        setLastPage(Math.max(1, Number(pagination.totalPages) || 1));
      } catch (err) {
        console.error("Failed to fetch dispatched products:", err);
        if (!isMounted) return;
        setRows([]);
        setTotalDocs(0);
        setLastPage(1);
      } finally {
        if (isMounted) setIsLoading(false);
      }
    };

    fetchDispatchedProducts();
    return () => {
      isMounted = false;
    };
  }, [page, limit, selectedClient, selectedStatus, debouncedSearch]);

  const mapRowToInitialCoa = useCallback((row) => {
    const qtyVal = row?.dispatchQty != null ? row.dispatchQty : "-";
    const uomVal = row?.uom ? ` ${row.uom}` : "";
    return {
      clientName: row?.client || "-",
      poNo: row?.poNo || "-",
      poDate: null,
      invoiceNo: row?.challanNo || "-",
      date: row?.challanDate || null,
      productName: row?.productName || "-",
      quantity: qtyVal !== "-" ? `${qtyVal}${uomVal}` : "-",
      packing: "-",
      totalShipper: "-",
      specs: {},
    };
  }, []);

  const fetchRowCoaDetails = useCallback(async (row) => {
    if (row.coaData && Object.keys(row.coaData).length > 0) {
      const saved = { ...row.coaData, _id: row._id };
      const none = (v) => !v || v === "-";
      if (!row.dispatchId || !none(saved.packing) || !none(saved.totalShipper)) return saved;
      // Saved before its shipping label was made: the packing and shippers from the label now, the rest as saved
      const now = await certificateOfAnalysisService
        .getDetails({ dispatchId: row.dispatchId, sobNo: row.sobNo, productName: row.productName, batchNo: row.batchNo })
        .then((r) => r?.data || r)
        .catch(() => null);
      return now ? { ...saved, packing: now.packing || saved.packing, totalShipper: now.totalShipper || saved.totalShipper } : saved;
    }
    const res = await certificateOfAnalysisService.getDetails({
      dispatchId: row.dispatchId,
      sobNo: row.sobNo,
      productName: row.productName,
      client: row.client,
      batchNo: row.batchNo,
    });
    const details = res?.data || res;
    if (!details || typeof details !== "object") {
      throw new Error("Certificate of Analysis details not found");
    }
    return details;
  }, []);

  const downloadCoaPdf = useCallback(async (itemsOrDetails) => {
    const itemsList = Array.isArray(itemsOrDetails)
      ? itemsOrDetails
      : itemsOrDetails
        ? [itemsOrDetails]
        : [];
    if (itemsList.length === 0) return;

    const blob = await renderPdf(<CertificateOfAnalysisPDF items={itemsList} company={company} />).toBlob();
    const sanitize = (val) =>
      String(val || "")
        .trim()
        .replace(/[^a-zA-Z0-9_-]+/g, "_")
        .replace(/^_+|_+$/g, "");
    const first = itemsList[0];
    const parts =
      itemsList.length === 1
        ? ["COA", sanitize(first?.productName), sanitize(first?.invoiceNo)]
        : ["COA", sanitize(first?.clientName), `${itemsList.length}_Products`];
    const filename = `${parts.filter(Boolean).join("_")}.pdf`;

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.setAttribute("download", filename);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, [company]);

  const saveCoaItems = useCallback(async () => {

    const savedRowIds = new Set(
      rows.filter((r) => r.coaData).map((r) => String(r._id || ""))
    );
    // Already saved: a saved certificate's row (a dispatched product's own row is not one, it is saved now)
    const existingKeys = new Set(rows.filter((r) => r.coaData).map(keyOf));
    let failed = 0;

    const results = await Promise.all(
      coaItems.map(async (item) => {
        const isSavedEdit = item._id && savedRowIds.has(String(item._id));
        const isNew = !existingKeys.has(keyOf(item));
        if (!isSavedEdit && !isNew) return null;

        const payload = {
          sobNo: item.sobNo || "-",
          client: item.clientName || "-",
          poNo: item.poNo || "-",
          poDate: item.poDate || "",
          productName: item.productName || "-",
          batchNo: item.batchNo || "-",
          dispatchQty: item.quantity || "-",
          challanNo: item.invoiceNo || "-",
          date: item.date || "",
          status: "Completed",
          dispatchId: item.dispatchId || undefined,
          coaData: item,
        };

        // A change of a saved one needs coa_update, a new one coa_create
        if (isSavedEdit ? !canUpdate : !canCreate) {
          failed++;
          return null;
        }
        try {
          const res = isSavedEdit
            ? await certificateOfAnalysisService.update(item._id, payload)
            : await certificateOfAnalysisService.create(payload);
          const doc = res?.data?.data || res?.data;
          return doc ? { ...doc, status: "Completed" } : null;
        } catch {
          failed++;
          return null;
        }
      })
    );

    const savedDocs = results.filter(Boolean);
    if (savedDocs.length > 0) {
      setRows((prev) => {
        const updatedMap = new Map(savedDocs.map((d) => [String(d._id), d]));
        // A dispatched product's own row goes once its certificate is saved (as the list shows it after a reload)
        const savedKeys = new Set(savedDocs.map(keyOf));
        const next = prev.filter((r) => r.coaData || !savedKeys.has(keyOf(r))).map((r) => updatedMap.get(String(r._id)) || r);
        const existingIds = new Set(prev.map((r) => String(r._id)));
        const added = savedDocs.filter((d) => !existingIds.has(String(d._id)));
        return [...added, ...next];
      });
    }
    if (failed > 0) {
      toast({
        title: "Some COAs could not be saved",
        description: `${failed} of ${coaItems.length} certificate(s) were not saved: check your rights (coa_create / coa_update) and try again.`,
        status: "warning",
        duration: 4000,
        isClosable: true,
      });
    }
    return { saved: savedDocs.length, failed };
  }, [canCreate, canUpdate, coaItems, rows, toast]);

  const handleSaveModalCoa = useCallback(async () => {
    if (!coaItems || coaItems.length === 0) return;
    setDownloadingModalPdf(true);
    try {
      const { saved, failed } = await saveCoaItems();
      // Something refused: its own toast said so, and the certificate stays open to save again
      if (failed) return;
      toast({
        title: "Saved",
        description: saved ? "Certificate of Analysis saved." : "This Certificate of Analysis is saved already.",
        status: "success",
        duration: 3000,
        isClosable: true,
      });
      onClose();
    } catch (err) {
      console.error("Failed to save COA:", err);
      toast({
        title: "Save Failed",
        description: "Failed to save Certificate of Analysis.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setDownloadingModalPdf(false);
    }
  }, [coaItems, onClose, saveCoaItems, toast]);

  const handleDownloadModalPdf = useCallback(async () => {
    if (!coaItems || coaItems.length === 0) return;
    setDownloadingModalPdf(true);
    try {
      await downloadCoaPdf(coaItems);
      // Downloaded by every reader; saved too when the user may save
      if (canSave && (await saveCoaItems()).failed) return;
      onClose();
    } catch (err) {
      console.error("Failed to generate COA PDF:", err);
      toast({
        title: "Download Failed",
        description: "Failed to generate Certificate of Analysis PDF.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setDownloadingModalPdf(false);
    }
  }, [canSave, coaItems, downloadCoaPdf, onClose, saveCoaItems, toast]);

  const handleOpenCreateModal = useCallback(async () => {
    setSelectedSobNos([]);
    setSelectedCreateClient("");
    setSobSearch("");
    onCreateOpen();
    if (sobOptions.length > 0) return;

    setSobLoading(true);
    try {
      // The SOBs whose Job Sheet is complete, with their batches and what the sheets produce (one call: the server
      // joins them, where the old page joined every SOB and Job Sheet here)
      const res = await certificateOfAnalysisService.getSobOptions();
      const seen = new Set();
      const uniqueSobs = [];
      listOf(res).forEach((sob) => {
        const sNo = String(sob.sobNo || "").trim();
        const prod = String(sob.productName || "").trim();
        if (!sNo) return;
        const dedupeKey = `${sNo}|${prod.toLowerCase()}`;
        if (seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        uniqueSobs.push({
          ...sob,
          client: { clientName: sob.clientName },
          product: { productName: prod },
          date: sob.createdAt,
          _selectedBatchNo: sob.batchNo || "",
          _selectedBatchQty: sob.qty || "",
          _selKey: dedupeKey,
        });
      });
      setSobOptions(uniqueSobs);
    } catch (err) {
      console.error("Failed to load SOBs:", err);
      toast({
        title: "Load Failed",
        description: "Could not load SOB list.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setSobLoading(false);
    }
  }, [onCreateOpen, sobOptions.length, toast]);

  const createClientOptions = useMemo(() => {
    const names = new Set();
    sobOptions.forEach((sob) => {
      const c = String(sob.client?.clientName || sob.clientName || "").trim();
      if (c) names.add(c);
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [sobOptions]);

  const filteredSobOptions = useMemo(() => {
    const q = sobSearch.trim().toLowerCase();
    return sobOptions.filter((sob) => {
      const client = String(sob.client?.clientName || sob.clientName || "").trim();
      if (selectedCreateClient && client !== selectedCreateClient) return false;
      if (!q) return true;
      const sNo = String(sob.sobNo || "").toLowerCase();
      const product = String(sob.product?.productName || sob.productName || "").toLowerCase();
      return sNo.includes(q) || client.toLowerCase().includes(q) || product.includes(q);
    });
  }, [sobOptions, sobSearch, selectedCreateClient]);

  const handleDownloadCreateCoa = useCallback(async () => {
    const selectedSobs = sobOptions.filter((s) => selectedSobNos.includes(s._selKey));
    if (selectedSobs.length === 0) return;

    const groupedMap = new Map();
    selectedSobs.forEach((sob) => {
      const sNo = String(sob.sobNo || "").trim();
      const prod = String(sob.product?.productName || sob.productName || "-").trim();
      const groupKey = `${sNo}|${prod.toLowerCase()}`;
      if (!groupedMap.has(groupKey)) {
        groupedMap.set(groupKey, {
          _id: sob._id,
          sobNo: sob.sobNo,
          client: sob.client?.clientName || sob.clientName || "-",
          poNo: sob.poNo || sob.orderReceivedId?.poNo || "-",
          poDate: sob.poDate || sob.orderReceivedId?.poDate || "",
          productName: prod,
          batches: [],
          qtySum: 0,
          date: sob.date || sob.createdAt || "",
          challanNo: "-",
        });
      }
      const entry = groupedMap.get(groupKey);
      if (sob._selectedBatchNo) entry.batches.push(sob._selectedBatchNo);
      entry.qtySum += Number(sob._selectedBatchQty) || 0;
    });

    const initialRows = Array.from(groupedMap.values()).map((g) => ({
      ...g,
      batchNo: g.batches.length > 0 ? g.batches.join(", ") : "-",
      dispatchQty: g.qtySum > 0 ? g.qtySum : "",
    }));

    setCoaItems(initialRows.map(mapRowToInitialCoa));
    setCoaLoading(true);
    onCreateClose();
    onOpen();

    try {
      const detailsList = await Promise.all(
        initialRows.map(async (row) => {
          const details = await fetchRowCoaDetails(row);
          return {
            ...details,
            sobNo: row.sobNo,
            batchNo: row.batchNo !== "-" ? row.batchNo : details.batchNo || "-",
            quantity:
              details.quantity && details.quantity !== "-"
                ? details.quantity
                : row.dispatchQty
                ? String(row.dispatchQty)
                : "-",
          };
        })
      );
      setCoaItems(detailsList);
    } catch (err) {
      console.error("Failed to load COA preview:", err);
      toast({
        title: "Load Failed",
        description: "Failed to load Certificate of Analysis preview.",
        status: "error",
        duration: 4000,
        isClosable: true,
      });
    } finally {
      setCoaLoading(false);
    }
  }, [fetchRowCoaDetails, mapRowToInitialCoa, onCreateClose, onOpen, selectedSobNos, sobOptions, toast]);

  const handleDownloadRowPdf = useCallback(
    async (row) => {
      if (!row) return;
      setDownloadingRowId(row._id);
      try {
        const details = await fetchRowCoaDetails(row);
        await downloadCoaPdf([details]);
      } catch (err) {
        console.error("Failed to download COA PDF:", err);
        toast({
          title: "Download Failed",
          description: "Failed to download Certificate of Analysis PDF.",
          status: "error",
          duration: 4000,
          isClosable: true,
        });
      } finally {
        setDownloadingRowId(null);
      }
    },
    [downloadCoaPdf, fetchRowCoaDetails, toast]
  );

  const handleOpenCoa = useCallback(
    async (row) => {
      if (!row) return;
      setCoaItems([mapRowToInitialCoa(row)]);
      setCoaLoading(true);
      onOpen();

      try {
        const details = await fetchRowCoaDetails(row);
        setCoaItems([details]);
      } catch (err) {
        console.error("Failed to load Certificate of Analysis details:", err);
        toast({
          title: "Load Failed",
          description: err?.message || "Failed to load Certificate of Analysis details.",
          status: "error",
          duration: 4000,
          isClosable: true,
        });
      } finally {
        setCoaLoading(false);
      }
    },
    [fetchRowCoaDetails, mapRowToInitialCoa, onOpen, toast]
  );

  const handleSelectedRowsChange = useCallback(
    (nextSelected) => {
      const list = Array.isArray(nextSelected) ? nextSelected : [];
      if (list.length === 0) {
        setSelectedRows([]);
        return;
      }

      const uniqueClients = new Set(
        list
          .map((item) => String(item?.client || "").trim().toLowerCase())
          .filter(Boolean)
      );

      if (uniqueClients.size > 1) {
        toast({
          title: "Same Client Required",
          description: "All selected products in one Certificate of Analysis must belong to the same client.",
          status: "warning",
          duration: 3500,
          isClosable: true,
        });
        return;
      }

      setSelectedRows(list);
    },
    [toast]
  );

  const handleOpenSelectedCoa = useCallback(async () => {
    if (!Array.isArray(selectedRows) || selectedRows.length === 0) return;

    const uniqueClients = new Set(
      selectedRows
        .map((item) => String(item?.client || "").trim().toLowerCase())
        .filter(Boolean)
    );
    if (uniqueClients.size > 1) {
      toast({
        title: "Same Client Required",
        description: "All selected products in one Certificate of Analysis must belong to the same client.",
        status: "warning",
        duration: 3500,
        isClosable: true,
      });
      return;
    }

    setCoaItems(selectedRows.map((row) => mapRowToInitialCoa(row)));
    setCoaLoading(true);
    onOpen();

    try {
      const resolved = await Promise.all(
        selectedRows.map((row) =>
          fetchRowCoaDetails(row).catch(() => mapRowToInitialCoa(row))
        )
      );
      setCoaItems(resolved);
    } catch (err) {
      console.error("Failed to load combined COA details:", err);
    } finally {
      setCoaLoading(false);
    }
  }, [fetchRowCoaDetails, mapRowToInitialCoa, onOpen, selectedRows, toast]);

  const handleSpecFieldChange = useCallback((globalIdx, fieldType, specKey, value) => {
    setCoaItems((prev) =>
      prev.map((item, idx) =>
        idx === globalIdx
          ? {
              ...item,
              [fieldType]: {
                ...(item?.[fieldType] || {}),
                [specKey]: value,
              },
            }
          : item
      )
    );
  }, []);

  const columns = useMemo(
    () => [
      {
        name: "Challan No",
        value: "challanNo",
        render: (row) => (
          <Text fontSize="11px" fontWeight="600" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {row.challanNo || "-"}
          </Text>
        ),
      },
      {
        name: "Date",
        value: "challanDate",
        render: (row) => (
          <Text fontSize="11px" whiteSpace="nowrap">
            {formatDisplayDate(row.challanDate || row.date)}
          </Text>
        ),
      },
      {
        name: "SOB No",
        value: "sobNo",
        render: (row) => (
          <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {row.sobNo || "-"}
          </Text>
        ),
      },
      {
        name: "PO No",
        value: "poNo",
        minW: "120px",
        render: (row) => (
          <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {row.poNo || "-"}
          </Text>
        ),
      },
      {
        name: "Client",
        value: "client",
        minW: "150px",
        render: (row) => (
          <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {row.client || "-"}
          </Text>
        ),
      },
      {
        name: "Product",
        value: "productName",
        minW: "180px",
        render: (row) => (
          <Text
            fontSize="11px"
            fontWeight="600"
            color="#275B9B"
            cursor="pointer"
            whiteSpace="normal"
            wordBreak="break-word"
            lineHeight="1.3"
            _hover={{ textDecoration: "underline", color: "#1A3F6E" }}
            onClick={() => handleOpenCoa(row)}
          >
            {row.productName || "-"}
          </Text>
        ),
      },
      {
        name: "Batch No",
        value: "batchNo",
        render: (row) => (
          <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {row.batchNo || "-"}
          </Text>
        ),
      },
      {
        name: "Dispatched Qty",
        value: "dispatchQty",
        render: (row) => {
          const qty = row.dispatchQty != null ? row.dispatchQty : "-";
          const uom = row.uom ? ` ${row.uom}` : "";
          return (
            <Text fontSize="11px" fontWeight="600" whiteSpace="nowrap">
              {qty !== "-" ? `${qty}${uom}` : "-"}
            </Text>
          );
        },
      },
      {
        name: "Status",
        value: "status",
        render: (row) => {
          const s = row.status || "Open";
          const lower = s.toLowerCase();
          const isOverrun = lower.includes("overrun") || lower.includes("extra");
          const color = isOverrun
            ? "#8950FC"
            : s === "Completed" || s === "Complete"
              ? "#1BC5BD"
              : s === "Partial" || s === "Partially Dispatched"
                ? "#FFA800"
                : "#275B9B";
          return (
            <Text fontSize="11px" fontWeight="600" color={color} whiteSpace="nowrap">
              {s}
            </Text>
          );
        },
      },
    ],
    [handleOpenCoa]
  );

  return (
    <Box display="flex" flexDirection="column" h="100%" p={2}>
      <Helmet>
        <title>Certificate of Analysis | Parthoffset</title>
      </Helmet>

      <VStack w="100%" h="100%" minH="0" spacing={2} align="stretch">
        <Flex
          direction={{ base: "column", md: "row" }}
          justify="space-between"
          align={{ base: "flex-start", md: "center" }}
          w="100%"
          px={1}
          py={1}
          gap={2}
        >
          <Text
            color="#3F4254"
            fontSize={{ base: "14px", md: "15px" }}
            fontWeight="700"
            whiteSpace="nowrap"
          >
            Certificate of Analysis — Dispatched Products
          </Text>

          <HStack
            spacing={2}
            wrap="wrap"
            align="center"
            justify={{ base: "flex-start", md: "flex-end" }}
          >
            <Tooltip label="You need the right to make Certificates of Analysis (coa_create)" isDisabled={canCreate} hasArrow>
              <span>
                <Button
                  size="xs"
                  h="28px"
                  bg="#275B9B"
                  color="white"
                  _hover={{ bg: "#1F487B" }}
                  isDisabled={!canCreate}
                  onClick={handleOpenCreateModal}
                >
                  Create
                </Button>
              </span>
            </Tooltip>
            {selectedRows.length > 0 && (
              <>
                <Button
                  size="xs"
                  h="28px"
                  bg="#275B9B"
                  color="white"
                  _hover={{ bg: "#1F487B" }}
                  onClick={handleOpenSelectedCoa}
                >
                  {selectedRows.length > 1
                    ? `Combined COA (${selectedRows.length})`
                    : "View Selected COA (1)"}
                </Button>
                <Button
                  size="xs"
                  h="28px"
                  variant="outline"
                  onClick={() => setSelectedRows([])}
                >
                  Clear
                </Button>
              </>
            )}

            <Select
              size="xs"
              borderRadius="md"
              borderColor="#E2E8F0"
              value={selectedClient}
              onChange={(e) => {
                setSelectedClient(e.target.value);
                setPage(1);
              }}
              w={{ base: "100%", sm: "150px" }}
              fontSize="xs"
              h="28px"
              bg="white"
              color="#4A5568"
              focusBorderColor="#275B9B"
            >
              <option value="all">All Clients</option>
              {clientOptions.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>

            <Select
              size="xs"
              borderRadius="md"
              borderColor="#E2E8F0"
              value={selectedStatus}
              onChange={(e) => {
                setSelectedStatus(e.target.value);
                setPage(1);
              }}
              w={{ base: "100%", sm: "130px" }}
              fontSize="xs"
              h="28px"
              bg="white"
              color="#4A5568"
              focusBorderColor="#275B9B"
            >
              <option value="all">Status: All</option>
              <option value="open">Open</option>
              <option value="partial">Partial</option>
              <option value="complete">Completed</option>
              <option value="overrun">Completed (Extra)</option>
            </Select>

            <InputGroup size="xs" w={{ base: "100%", sm: "230px" }}>
              <InputLeftElement pointerEvents="none" h="28px">
                <Icon as={BiSearchAlt} color="#A0AEC0" fontSize="14px" />
              </InputLeftElement>
              <Input
                size="xs"
                h="28px"
                pl="26px"
                borderRadius="md"
                borderColor="#E2E8F0"
                placeholder="Search Challan / PO / SOB / Product / Batch"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                fontSize="xs"
                bg="white"
                focusBorderColor="#275B9B"
              />
            </InputGroup>
          </HStack>
        </Flex>

        <Box flex="1" w="100%" position="relative" minH="0">
          {isLoading ? (
            <Center h="100%" py={10}>
              <Spinner size="md" color="#275B9B" />
            </Center>
          ) : (
            <TableComponent
              columns={columns}
              data={rows}
              updateurl=""
              viewurl=""
              deleteurl=""
              selectedRows={selectedRows}
              setSelectedRows={handleSelectedRowsChange}
              updatePermission={false}
              deletePermission={false}
              viewPermission={false}
              actionsShow={true}
              actionMenu={false}
              viewOnlyCondition={false}
              compactActions={true}
              renderExtraActions={(row) => (
                <Tooltip label="Download PDF" placement="top">
                  <span>
                    <CustomIconButton
                      designType={1}
                      icon={<FiDownload color="#275B9B" />}
                      onClick={() => handleDownloadRowPdf(row)}
                      isLoading={downloadingRowId === row._id}
                      size="xs"
                      aria-label="Download PDF"
                    />
                  </span>
                </Tooltip>
              )}
              page={page}
              limit={limit}
              moduleName="certificateOfAnalysis"
              showCheckbox={true}
            />
          )}
        </Box>

        <Pagination
          page={page}
          setPage={setPage}
          lastPage={lastPage}
          totalDocs={totalDocs}
          limit={limit}
          setLimit={setLimit}
        />
      </VStack>

      <Modal isOpen={isOpen} onClose={onClose} size="4xl" isCentered scrollBehavior="inside">
        <ModalOverlay />
        <ModalContent borderRadius="md">
          <ModalHeader
            textAlign="center"
            fontSize="md"
            fontWeight="700"
            color="#181C32"
            borderBottom={cellBorder}
            py={3}
          >
            Certificate of Analysis
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody py={3} px={4}>
            {coaLoading ? (
              <Center py={10}>
                <Spinner size="md" color="#275B9B" />
              </Center>
            ) : (
              <VStack spacing={3} align="stretch">
                {coaPages.map((pageItems, pageIdx) => {
                  const pageHeader = buildCoaPageHeader(pageItems);

                  return (
                    <Box
                      key={`modal-coa-page-${pageIdx}`}
                      border={coaPages.length > 1 ? "1px solid #CBD5E0" : undefined}
                      borderRadius={coaPages.length > 1 ? "md" : undefined}
                      p={coaPages.length > 1 ? 2.5 : 0}
                    >
                      {coaPages.length > 1 && (
                        <Text fontSize="11px" fontWeight="700" color="#275B9B" mb={1.5}>
                          Page {pageIdx + 1} of {coaPages.length}
                        </Text>
                      )}

                      <VStack spacing={2.5} align="stretch">
                        <VStack spacing={0.5} align="center">
                          <Image src={letterhead.logo} alt={letterhead.name} h="36px" objectFit="contain" />
                          {letterhead.address && (
                            <Text fontSize="11px" color="#3F4254" textAlign="center">
                              {letterhead.address}
                            </Text>
                          )}
                          {letterhead.email && (
                            <Text fontSize="11px" color="#3F4254" textAlign="center">
                              Email: {letterhead.email}
                            </Text>
                          )}
                        </VStack>
                        {/* Shared Header Details Table */}
                        <Box overflowX="auto">
                          <Table size="sm" variant="unstyled" border={cellBorder} sx={coaTableSx}>
                            <Tbody>
                              <Tr>
                                <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                  Client Name
                                </Td>
                                <Td border={cellBorder} colSpan={3} fontWeight="700" fontSize="12px" color="#181C32" py={2} px={3}>
                                  {pageHeader.clientName}
                                </Td>
                              </Tr>
                              <Tr>
                                <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                  PO Number
                                </Td>
                                <Td border={cellBorder} fontSize="12px" color="#181C32" w="30%" py={2} px={3}>
                                  {pageHeader.poNo}
                                </Td>
                                <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                  PO Date
                                </Td>
                                <Td border={cellBorder} fontSize="12px" color="#181C32" w="30%" py={2} px={3}>
                                  {pageHeader.poDate}
                                </Td>
                              </Tr>
                              <Tr>
                                <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                  Invoice Number
                                </Td>
                                <Td border={cellBorder} fontSize="12px" color="#181C32" w="30%" py={1.5} px={2}>
                                  <Input
                                    size="xs"
                                    fontSize="12px"
                                    placeholder="Enter invoice number"
                                    value={pageHeader.invoiceNo === "-" ? "" : pageHeader.invoiceNo}
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const start = pageIdx * 2;
                                      const end = start + pageItems.length;
                                      setCoaItems((prev) =>
                                        prev.map((it, idx) =>
                                          idx >= start && idx < end ? { ...it, invoiceNo: val } : it
                                        )
                                      );
                                    }}
                                  />
                                </Td>
                                <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                  Date
                                </Td>
                                <Td border={cellBorder} fontSize="12px" color="#181C32" w="30%" py={1.5} px={2}>
                                  <Input
                                    size="xs"
                                    type="date"
                                    fontSize="12px"
                                    value={
                                      /^\d{4}-\d{2}-\d{2}/.test(String(pageItems[0]?.date || ""))
                                        ? String(pageItems[0].date).slice(0, 10)
                                        : ""
                                    }
                                    onChange={(e) => {
                                      const val = e.target.value;
                                      const start = pageIdx * 2;
                                      const end = start + pageItems.length;
                                      setCoaItems((prev) =>
                                        prev.map((it, idx) =>
                                          idx >= start && idx < end ? { ...it, date: val } : it
                                        )
                                      );
                                    }}
                                  />
                                </Td>
                              </Tr>
                            </Tbody>
                          </Table>
                        </Box>

                        {pageItems.map((item, itemIdx) => {
                          const globalIdx = pageIdx * 2 + itemIdx;
                          const batchText = String(item?.batchNo || "").trim();
                          const hasBatchNo = Boolean(batchText && batchText !== "-");
                          const visibleSpecRows = COA_SPEC_ROWS.filter(
                            (specRow) =>
                              specRow.key === "printingMethod" ||
                              hasCoaSpecValue(item?.specs?.[specRow.key])
                          );

                          return (
                            <Box key={`modal-coa-item-${pageIdx}-${itemIdx}`} overflowX="auto">
                              <Table size="sm" variant="unstyled" border={cellBorder} sx={coaTableSx}>
                                <Tbody>
                                  <Tr>
                                    <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                      Product Name
                                    </Td>
                                    <Td border={cellBorder} fontWeight="700" fontSize="12px" color="#181C32" w="35%" py={2} px={3}>
                                      {item?.productName || "-"}
                                    </Td>
                                    <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="22.5%" py={2} px={3}>
                                      Quantity
                                    </Td>
                                    <Td border={cellBorder} fontSize="12px" color="#181C32" w="22.5%" py={1.5} px={2}>
                                      {item?.challanNo && item.challanNo !== "-" ? (
                                        item?.quantity || "-"
                                      ) : (
                                        <Input
                                          size="xs"
                                          fontSize="12px"
                                          placeholder="Enter quantity"
                                          value={item?.quantity === "-" ? "" : item?.quantity || ""}
                                          onChange={(e) => {
                                            const val = e.target.value;
                                            setCoaItems((prev) =>
                                              prev.map((it, idx) =>
                                                idx === globalIdx ? { ...it, quantity: val } : it
                                              )
                                            );
                                          }}
                                        />
                                      )}
                                    </Td>
                                  </Tr>
                                  <Tr>
                                    <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                      Packing
                                    </Td>
                                    <Td border={cellBorder} fontSize="12px" color="#181C32" w="35%" py={2} px={3} whiteSpace="pre-line">
                                      {item?.packing || "-"}
                                    </Td>
                                    <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="22.5%" py={2} px={3}>
                                      Total Shipper
                                    </Td>
                                    <Td border={cellBorder} fontSize="12px" color="#181C32" w="22.5%" py={2} px={3}>
                                      {item?.totalShipper || "-"}
                                    </Td>
                                  </Tr>
                                  {hasBatchNo && (
                                    <Tr>
                                      <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                        Batch No
                                      </Td>
                                      <Td border={cellBorder} colSpan={3} fontSize="12px" color="#181C32" py={2} px={3}>
                                        {batchText}
                                      </Td>
                                    </Tr>
                                  )}

                                  {visibleSpecRows.length > 0 && (
                                    <>
                                      <Tr bg="#E2E8F0">
                                        <Td border={cellBorder} fontSize="11px" fontWeight="700" color="#181C32" w="20%" py={2} px={3} />
                                        <Td border={cellBorder} fontSize="11px" fontWeight="700" color="#181C32" w="35%" py={2} px={3}>
                                          Specification
                                        </Td>
                                        <Td border={cellBorder} fontSize="11px" fontWeight="700" color="#181C32" w="22.5%" py={2} px={3}>
                                          Finding
                                        </Td>
                                        <Td border={cellBorder} fontSize="11px" fontWeight="700" color="#181C32" w="22.5%" py={2} px={3}>
                                          Remarks
                                        </Td>
                                      </Tr>
                                      {visibleSpecRows.map((specRow) => (
                                        <Tr key={specRow.key}>
                                          <Td border={cellBorder} bg="#EDF2F7" fontWeight="700" fontSize="12px" color="#181C32" w="20%" py={2} px={3}>
                                            {specRow.label}
                                          </Td>
                                          <Td border={cellBorder} fontSize="12px" color="#181C32" w="35%" py={2} px={3}>
                                            {item?.specs?.[specRow.key] || "-"}
                                          </Td>
                                          <Td border={cellBorder} w="22.5%" py="2px !important" px="4px !important">
                                            <Input
                                              size="xs"
                                              h="22px"
                                              px={1.5}
                                              fontSize="11.5px"
                                              color="#181C32"
                                              bg="white"
                                              borderColor="#E2E8F0"
                                              borderRadius="sm"
                                              _hover={{ borderColor: "#CBD5E0" }}
                                              _focus={{ borderColor: "#275B9B", boxShadow: "0 0 0 1px #275B9B" }}
                                              placeholder="Enter finding"
                                              value={item?.findings?.[specRow.key] || ""}
                                              onChange={(e) =>
                                                handleSpecFieldChange(globalIdx, "findings", specRow.key, e.target.value)
                                              }
                                            />
                                          </Td>
                                          <Td border={cellBorder} w="22.5%" py="2px !important" px="4px !important">
                                            <Input
                                              size="xs"
                                              h="22px"
                                              px={1.5}
                                              fontSize="11.5px"
                                              color="#181C32"
                                              bg="white"
                                              borderColor="#E2E8F0"
                                              borderRadius="sm"
                                              _hover={{ borderColor: "#CBD5E0" }}
                                              _focus={{ borderColor: "#275B9B", boxShadow: "0 0 0 1px #275B9B" }}
                                              placeholder="Enter remarks"
                                              value={item?.remarks?.[specRow.key] || ""}
                                              onChange={(e) =>
                                                handleSpecFieldChange(globalIdx, "remarks", specRow.key, e.target.value)
                                              }
                                            />
                                          </Td>
                                        </Tr>
                                      ))}
                                    </>
                                  )}
                                </Tbody>
                              </Table>
                            </Box>
                          );
                        })}
                      </VStack>
                    </Box>
                  );
                })}
              </VStack>
            )}
          </ModalBody>
          <ModalFooter borderTop={cellBorder} py={2.5} px={5} gap={2}>
            <Tooltip label="You need the right to make or edit Certificates of Analysis (coa_create / coa_update)" isDisabled={canSave} hasArrow>
              <span>
                <Button
                  size="sm"
                  colorScheme="green"
                  isLoading={downloadingModalPdf}
                  isDisabled={!canSave || coaLoading || coaItems.length === 0}
                  onClick={handleSaveModalCoa}
                >
                  Save
                </Button>
              </span>
            </Tooltip>
            <Button
              size="sm"
              bg="#275B9B"
              color="white"
              _hover={{ bg: "#1F487B" }}
              leftIcon={<FiDownload />}
              isLoading={downloadingModalPdf}
              isDisabled={coaLoading || coaItems.length === 0}
              onClick={handleDownloadModalPdf}
            >
              Download PDF
            </Button>
            <Button size="sm" variant="outline" onClick={onClose}>
              Close
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={isCreateOpen} onClose={onCreateClose} size="md" isCentered>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader fontSize="15px" fontWeight="700" borderBottom={cellBorder} py={3} px={5}>
            Create Certificate of Analysis
          </ModalHeader>
          <ModalCloseButton />
          <ModalBody py={4} px={5}>
            <VStack spacing={3} align="stretch">
              <Input
                size="sm"
                placeholder="Search SOB No, Client, or Product..."
                value={sobSearch}
                onChange={(e) => setSobSearch(e.target.value)}
              />
              {sobLoading ? (
                <Center py={4}>
                  <Spinner size="sm" color="#275B9B" />
                </Center>
              ) : (
                <>
                  <Select
                    size="sm"
                    placeholder="All Clients"
                    value={selectedCreateClient}
                    onChange={(e) => {
                      setSelectedCreateClient(e.target.value);
                      setSelectedSobNos([]);
                    }}
                  >
                    {createClientOptions.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </Select>
                  <Box
                    maxH="220px"
                    overflowY="auto"
                    border="1px solid #CBD5E0"
                    borderRadius="md"
                    p={2}
                  >
                    {filteredSobOptions.length === 0 ? (
                      <Text fontSize="xs" color="gray.500" textAlign="center" py={2}>
                        No matching SOBs found
                      </Text>
                    ) : (
                      <VStack spacing={1.5} align="stretch">
                        {filteredSobOptions.slice(0, 100).map((sob) => {
                          const sNo = String(sob.sobNo || "").trim();
                          const client = sob.client?.clientName || sob.clientName || "";
                          const prod = sob.product?.productName || sob.productName || "";
                          const bNo = sob._selectedBatchNo || "";
                          const selKey = sob._selKey;
                          const label = [sNo, client, prod, bNo].filter(Boolean).join(" — ");
                          const isChecked = selectedSobNos.includes(selKey);
                          return (
                            <Checkbox
                              key={selKey}
                              size="sm"
                              isChecked={isChecked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  if (selectedSobNos.length > 0) {
                                    const firstSob = sobOptions.find((s) =>
                                      selectedSobNos.includes(s._selKey)
                                    );
                                    const firstClient = String(
                                      firstSob?.client?.clientName || firstSob?.clientName || ""
                                    )
                                      .trim()
                                      .toLowerCase();
                                    const currentClient = String(client).trim().toLowerCase();
                                    if (firstClient && currentClient && firstClient !== currentClient) {
                                      toast({
                                        title: "Different Client",
                                        description: "You can only select SOBs for the same client.",
                                        status: "warning",
                                        duration: 3000,
                                        isClosable: true,
                                      });
                                      return;
                                    }
                                  }
                                  setSelectedSobNos((prev) => [...prev, selKey]);
                                } else {
                                  setSelectedSobNos((prev) => prev.filter((item) => item !== selKey));
                                }
                              }}
                            >
                              <Text fontSize="xs" noOfLines={1}>
                                {label}
                              </Text>
                            </Checkbox>
                          );
                        })}
                      </VStack>
                    )}
                  </Box>
                </>
              )}
            </VStack>
          </ModalBody>
          <ModalFooter borderTop={cellBorder} py={2.5} px={5} gap={2}>
            <Tooltip label="Tick one or more SOBs first" isDisabled={selectedSobNos.length > 0 || sobLoading} hasArrow>
              <span>
                <Button
                  size="sm"
                  bg="#275B9B"
                  color="white"
                  _hover={{ bg: "#1F487B" }}
                  isDisabled={selectedSobNos.length === 0 || sobLoading}
                  onClick={handleDownloadCreateCoa}
                >
                  {selectedSobNos.length > 0
                    ? `Preview COA (${selectedSobNos.length})`
                    : "Preview COA"}
                </Button>
              </span>
            </Tooltip>
            <Button size="sm" variant="outline" onClick={onCreateClose}>
              Close
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </Box>
  );
}
