//DispatchListing.jsx//

import React, { useState, useEffect, useMemo } from "react";
import { Helmet } from "react-helmet";
import {
  Box,
  Flex,
  VStack,
  HStack,
  Text,
  Input,
  InputGroup,
  InputLeftElement,
  Icon,
  Select,
  Button,
  Spinner,
  Center,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Badge,
} from "@chakra-ui/react";
import { BiPlus, BiSearchAlt } from "react-icons/bi";
import { useNavigate, useLocation } from "react-router-dom";
import TableComponent from "../../../Admin/components/TableComponent";
import apiClient from "../../../api/client";
import { usePermission } from "../../../hooks/usePermission";
import { ReasonDialog } from "../../../shared/doc";
import { messageOf, useDocAction } from "../../../shared/doc/useFlowDoc";
import FieldsDialog from "../../../shared/erp/FieldsDialog";
import ErpDialog from "../../../shared/erp/ErpDialog";
import DeliveryDialog from "../components/DeliveryDialog";
import Pagination from "../../../Admin/components/Pagination";
import { dispatchService, clientService, salesOrderBookingService } from "../../../api/services";
import { computeClientSimilarity } from "../utils/pdfChallanParser";

export const isFromSept1OrLater = () => true;

// Expanded Sub-table for Multi-Batch Products (Job Sheet Pattern)
const DispatchExpandedBatchTable = ({ row, onCancel, onReturn, onReturns, onPack, onShip, onDeliver, onLabel }) => {
  const batches = Array.isArray(row?.lines) ? row.lines : Array.isArray(row?.batches) ? row.batches : [];

  if (batches.length === 0) {
    return (
      <Box pl="40px" py={1} bg="transparent">
        <Text fontSize="xs" color="gray.500" fontStyle="italic">
          No batch details available.
        </Text>
      </Box>
    );
  }

  return (
    <Box
      pl="40px"
      pr={0}
      py={0}
      bg="transparent"
      overflowX="auto"
    >
      <Table size="xs" variant="simple" sx={{ tableLayout: "auto", width: "auto" }}>
        <Thead bg="gray.100">
          <Tr>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Challan No.</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Date</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Batch No.</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Ordered</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Prev Disp</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Produced</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Dispatched</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Balance</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Status</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Invoice</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1} px={2} whiteSpace="nowrap">Delivery</Th>
            {(onCancel || onReturn || onReturns || onPack || onDeliver || onLabel) && <Th py={1} px={2} />}
          </Tr>
        </Thead>
        <Tbody>
          {batches.map((b, idx) => {
            const isOverrun =
              (b.status || "").toLowerCase().includes("overrun") ||
              (b.status || "").toLowerCase().includes("extra") ||
              b.isOverrun ||
              (typeof b.balance === "string" && b.balance.startsWith("+"));

            const statusColor = isOverrun
              ? "#8950FC"
              : b.status === "Completed" || b.status === "Complete"
              ? "#1BC5BD"
              : b.status === "Partial" || b.status === "Partially Dispatched"
              ? "#FFA800"
              : "#275B9B";

            return (
              <Tr
                key={idx}
                bg={idx % 2 === 0 ? "white" : "gray.50"}
                _hover={{ bg: "gray.100" }}
              >
                <Td py={1} px={2} fontSize="12px" color="black" fontWeight="600" whiteSpace="nowrap">
                  {b.challanNo || "-"}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="gray.600" whiteSpace="nowrap">
                  {b.date || "-"}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="black" fontWeight="500" whiteSpace="nowrap">
                  {b.batchNo || "-"}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap">
                  {b.ordered != null ? b.ordered : "-"}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap">
                  {b.alreadyDisp != null ? b.alreadyDisp : 0}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap">
                  {b.produced != null && b.produced !== "" ? b.produced : "-"}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="black" fontWeight="bold" whiteSpace="nowrap">
                  {b.dispatched != null ? b.dispatched : "-"}
                </Td>
                <Td
                  py={1}
                  px={2}
                  fontSize="12px"
                  fontWeight={isOverrun ? "bold" : "normal"}
                  color={isOverrun ? "#8950FC" : "black"}
                  whiteSpace="nowrap"
                >
                  {b.balance != null ? b.balance : "-"}
                </Td>
                <Td
                  py={1}
                  px={2}
                  fontSize="12px"
                  fontWeight="bold"
                  color={statusColor}
                  whiteSpace="nowrap"
                >
                  {b.status || "Open"}
                </Td>
                <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap" data-testid={`dispatch-invoice-${b.challanNo}`}>{b.invoiceNo || "-"}</Td>
                <Td py={1} px={2} fontSize="12px" whiteSpace="nowrap" data-testid={`dispatch-delivery-${b.challanNo}`}
                  color={b.deliveredAt ? (b.damaged || b.short ? "#FFA800" : "#1BC5BD") : "gray.600"} fontWeight={b.deliveredAt ? "bold" : "normal"}
                  title={b.deliveredAt ? `Received by ${b.receivedBy}${b.damaged ? `, ${b.damaged} damaged` : ""}${b.short ? `, ${b.short} short` : ""}` : undefined}>
                  {b.deliveredAt ? `Delivered ${new Date(b.deliveredAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short" })}${b.damaged || b.short ? " (with loss)" : ""}` : b.dispatchStatus === "dispatched" ? "On its way" : "-"}
                </Td>
                {(onCancel || onReturn || onReturns || onPack || onDeliver || onLabel) && (
                  <Td py={1} px={2} whiteSpace="normal" minW="235px" maxW="300px">
                    {b.dispatchId && onDeliver && b.dispatchStatus === "dispatched" && <Text as="button" type="button" fontSize="11px" color="blue.600" textDecoration="underline" mr={3} onClick={() => onDeliver(b)} data-testid={`dispatch-deliver-${b.challanNo}`}>Delivery…</Text>}
                    {b.lineId && onLabel && b.dispatchStatus === "dispatched" && <Text as="button" type="button" fontSize="11px" color="blue.600" textDecoration="underline" mr={3} onClick={() => onLabel(b)} data-testid={`dispatch-label-${b.challanNo}`}>Shipping label…</Text>}
                    {b.dispatchId && onPack && <Text as="button" type="button" fontSize="11px" color="blue.600" textDecoration="underline" mr={3} onClick={() => onPack(b)} data-testid={`dispatch-pack-${b.challanNo}`}>Packing Slip…</Text>}
                    {b.dispatchId && onShip && <Text as="button" type="button" fontSize="11px" color="blue.600" textDecoration="underline" mr={3} onClick={() => onShip(b)} data-testid={`dispatch-ship-${b.challanNo}`}>Shipment…</Text>}
                    {b.dispatchId && onReturn && <Text as="button" type="button" fontSize="11px" color="blue.600" textDecoration="underline" mr={3} onClick={() => onReturn(b)} data-testid={`dispatch-return-${b.challanNo}`}>Return…</Text>}
                    {b.dispatchId && onReturns && <Text as="button" type="button" fontSize="11px" color="blue.600" textDecoration="underline" mr={3} onClick={() => onReturns(b)} data-testid={`dispatch-returns-${b.challanNo}`}>Returns…</Text>}
                    {b.dispatchId && onCancel && <Text as="button" type="button" fontSize="11px" color="red.600" textDecoration="underline" onClick={() => onCancel(b)} data-testid={`dispatch-cancel-${b.challanNo}`}>Cancel…</Text>}
                  </Td>
                )}
              </Tr>
            );
          })}
        </Tbody>
      </Table>
    </Box>
  );
};

export default function DispatchListing() {
  const navigate = useNavigate();
  const location = useLocation();
  // Owner 2026-11-22: a dispatch cancelled from the screen (its pieces back in finished goods, its order open again)
  const { hasPermission } = usePermission();
  const mayCancel = hasPermission("dispatch_delete");
  const { busy: cancelBusy, act } = useDocAction();
  const [cancelling, setCancelling] = useState(null);
  // A customer's return against a challan (owner 2026-11-22): its lines, what each may still take back, the reasons
  const mayReturn = hasPermission("customerReturn_create");
  const [returning, setReturning] = useState(null);
  const openReturn = async (b) => {
    try {
      const res = await apiClient.get(`/dispatch/${b.dispatchId}/returns`);
      setReturning({ ...b, info: res.data });
    } catch (err) {
      await act(() => Promise.reject(err), "", "Can't open the return");
    }
  };
  // A Packing Slip of a challan (ERPNext: Delivery Note › Create › Packing Slip, owner 2026-12-02): a draft of every line
  // not packed yet, opened to fill in; every line packed: its slips' list
  const mayPack = hasPermission("dispatch_create");
  const openPacking = async (b) => {
    try {
      const res = await apiClient.post(`/packing-slip/from-dispatch/${b.dispatchId}`, {});
      const made = res.data;
      navigate(`/admin/dispatch/packing-slip/edit/${made?._id ?? made?.id}`);
    } catch (err) {
      const why = messageOf(err, "");
      if (/packed already/.test(why)) navigate("/admin/dispatch/packing-slip", { state: { search: b.challanNo } });
      else await act(() => Promise.reject(err), "", "Can't make the Packing Slip");
    }
  };
  // A challan line's shipping label, filled from it (its certificate then says the packing); all of it on labels
  // already: the last one opens
  const mayLabel = hasPermission("shippingLabel_create");
  const openLabel = async (b) => {
    const filled = await act(() => apiClient.get(`/shipping-label/from-dispatch?line=${b.lineId}`), null, "Can't make the shipping label");
    if (!filled?.data) return;
    if (filled.data.quantity > 0) navigate(`/admin/shipping-label/create?line=${b.lineId}`);
    else navigate(`/admin/shipping-label/view/${filled.data.labelIds[0]}`);
  };
  // A Shipment of a challan (ERPNext: Delivery Note › Create › Shipment, owner 2026-12-02): a new one filled from it (the
  // plant to the customer's ship-to address), not saved until its parcels and value are in
  const openShipment = async (b) => {
    const filled = await act(() => apiClient.get(`/shipment/prefill/${b.dispatchId}`), null, "Can't make the Shipment");
    if (filled?.data) navigate("/admin/dispatch/shipment/new", { state: { prefill: filled.data } });
  };
  // A challan's returns, each cancelled with a reason (a return entered on the wrong challan blocks its dispatch's cancel)
  const [returnsOf, setReturnsOf] = useState(null);
  const [cancellingReturn, setCancellingReturn] = useState(null);
  const openReturns = async (b) => {
    try {
      const res = await apiClient.get(`/dispatch/${b.dispatchId}/returns`);
      setReturnsOf({ ...b, returns: res.data?.returns || [] });
    } catch (err) {
      await act(() => Promise.reject(err), "", "Can't open the returns");
    }
  };

  // A challan's invoice and proof of delivery (owner 2026-12-21): seen by its readers, changed with dispatch_update
  const mayDeliver = hasPermission("dispatch_update");
  const [delivering, setDelivering] = useState(null);

  const [selectedRows, setSelectedRows] = useState([]);
  const [selectedClient, setSelectedClient] = useState("all");
  const [selectedStatus, setSelectedStatus] = useState("all");
  const [searchQuery, setSearchQuery] = useState(
    location.state?.search || location.state?.filterText || ""
  );
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(10);

  useEffect(() => {
    if (location.state?.search || location.state?.filterText) {
      setSearchQuery(location.state.search || location.state.filterText);
      setPage(1);
    }
  }, [location.state]);

  const [dispatches, setDispatches] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  // Registered ERP Clients for full name resolution
  const [erpClients, setErpClients] = useState([]);

  useEffect(() => {
    let isMounted = true;
    clientService
      .getAll({ limit: 1000 })
      .then((res) => {
        const docs =
          res?.data?.data?.docs ||
          res?.data?.docs ||
          res?.data?.data ||
          (Array.isArray(res?.data) ? res.data : []);
        if (isMounted && Array.isArray(docs)) {
          const names = docs
            .map((c) => (c.clientName || c.name || "").trim())
            .filter(Boolean);
          setErpClients(names);
        }
      })
      .catch(() => {});

    salesOrderBookingService
      .getAll({ limit: 5000 })
      .then((res) => {
        const rawDocs =
          res?.data?.data?.data ||
          res?.data?.data?.docs ||
          res?.data?.data ||
          (Array.isArray(res?.data) ? res.data : []);
        const docs = Array.isArray(rawDocs) ? rawDocs : [];
        if (isMounted && docs.length > 0) {
          const map = new Map();
          const dMap = new Map();
          docs.forEach((sob) => {
            const sNo = (sob.sobNo || "").trim().toLowerCase();
            const prodName =
              sob.product?.productName ||
              sob.productName ||
              (Array.isArray(sob.products) && sob.products[0]?.productName) ||
              "";
            if (sNo && prodName) {
              map.set(sNo, prodName.trim());
            }
            if (sNo) {
              const rawDate = sob.date || sob.createdAt || sob.bookingDate || sob.orderDate;
              dMap.set(sNo, rawDate);
            }
          });
          setSobProductMap(map);
          setSobDateMap(dMap);
        }
      })
      .catch(() => {});

    return () => {
      isMounted = false;
    };
  }, []);

  const [sobProductMap, setSobProductMap] = useState(new Map());
  const [sobDateMap, setSobDateMap] = useState(new Map());

  const resolveOfficialProductName = (sobNo, rawProductName) => {
    if (sobNo && sobNo !== "-") {
      const sKey = sobNo.trim().toLowerCase();
      if (sobProductMap.has(sKey)) {
        return sobProductMap.get(sKey);
      }
    }
    return (rawProductName || "-").trim();
  };

  const resolveFullClientName = (rawClient) => {
    if (!rawClient || rawClient === "-") return "-";
    const cleanRaw = String(rawClient).trim();
    if (erpClients.length === 0) return cleanRaw;

    // 1. Exact match (case-insensitive)
    const exact = erpClients.find((c) => c.toLowerCase() === cleanRaw.toLowerCase());
    if (exact) return exact;

    // 2. Contains match: if registered name contains the raw name or vice versa
    const lowerRaw = cleanRaw.toLowerCase();
    const contains = erpClients.find((c) => {
      const lowerC = c.toLowerCase();
      return (lowerC.includes(lowerRaw) && lowerRaw.length >= 3) || (lowerRaw.includes(lowerC) && lowerC.length >= 3);
    });
    if (contains) return contains;

    // 3. Similarity match using computeClientSimilarity
    const matched = erpClients.find((c) => computeClientSimilarity(cleanRaw, c));
    if (matched) return matched;

    return cleanRaw;
  };

  // Column definitions matching the ERP standard format and requested fields
  const columns = [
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
      minW: "140px",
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
      render: (row) => {
        const fullClient = resolveFullClientName(row.client);
        return (
          <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {fullClient || row.client || "-"}
          </Text>
        );
      },
    },
    {
      name: "Product",
      value: "product",
      minW: "180px",
      render: (row) => (
        <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
          {row.product || "-"}
        </Text>
      ),
    },
    {
      name: "Batch No",
      value: "batchNo",
      render: (row) => {
        const lines = row.lines || row.batches || [];
        const uniqueBatches = Array.from(new Set(lines.map((l) => l.batchNo).filter((b) => b && b !== "-")));
        const uniqueChallans = Array.from(new Set(lines.map((l) => l.challanNo).filter((c) => c && c !== "-")));

        if (uniqueBatches.length > 1) {
          return (
            <Badge
              bg="#E8FFF3"
              color="#1BC5BD"
              border="1px solid #B5EEDB"
              fontSize="10px"
              fontWeight="700"
              px={2}
              py={0.5}
              borderRadius="md"
            >
              {uniqueBatches.length} Batches
            </Badge>
          );
        }

        if (uniqueChallans.length > 1) {
          return (
            <HStack spacing={1}>
              <Text fontSize="11px" fontWeight="600">
                {uniqueBatches[0] || row.batchNo || "-"}
              </Text>
              <Badge
                bg="#EBF5FF"
                color="#3182CE"
                border="1px solid #BEE3F8"
                fontSize="9px"
                fontWeight="700"
                px={1.5}
                py={0.2}
                borderRadius="md"
              >
                {uniqueChallans.length} Challans
              </Badge>
            </HStack>
          );
        }

        return (
          <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
            {row.batchNo || "-"}
          </Text>
        );
      },
    },
    {
      name: "Ordered",
      value: "ordered",
    },
    {
      name: "Prev Disp",
      value: "alreadyDisp",
      render: (row) => (
        <Text
          fontSize="11px"
          color={Number(row.alreadyDisp) > 0 ? "#275B9B" : "gray.600"}
          fontWeight={Number(row.alreadyDisp) > 0 ? "600" : "normal"}
        >
          {row.alreadyDisp != null ? row.alreadyDisp : 0}
        </Text>
      ),
    },
    {
      name: "Produced",
      value: "produced",
    },
    {
      name: "Dispatched",
      value: "dispatched",
    },
    {
      name: "Dispatch Challan No",
      value: "challanNo",
      render: (row) => (
        <Text fontSize="11px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.3">
          {row.challanNo || "-"}
        </Text>
      ),
    },
    {
      name: "Date",
      value: "date",
    },
    {
      name: "Balance",
      value: "balance",
      render: (row) => {
        const isOverrun =
          (row.status || "").toLowerCase().includes("overrun") ||
          (row.status || "").toLowerCase().includes("extra") ||
          row.isOverrun ||
          (typeof row.balance === "string" && row.balance.startsWith("+"));
        if (isOverrun) {
          const displayVal = String(row.balance).startsWith("+") ? row.balance : `+${row.balance}`;
          return (
            <Text fontSize="11px" fontWeight="700" color="#8950FC">
              {displayVal}
            </Text>
          );
        }
        return <Text fontSize="11px">{row.balance != null ? row.balance : "-"}</Text>;
      },
    },
    {
      name: "Status",
      value: "status",
      render: (row) => {
        const s = row.status || "Open";
        const isOverrun = s.toLowerCase().includes("overrun") || s.toLowerCase().includes("extra");
        const color =
          isOverrun
            ? "#8950FC"
            : s === "Completed" || s === "Complete"
            ? "#1BC5BD"
            : s === "Partial" || s === "Partially Dispatched"
            ? "#FFA800"
            : "#275B9B";
        return (
          <Text fontSize="11px" fontWeight="600" color={color}>
            {s}
          </Text>
        );
      },
    },
  ];

  // Fetch dispatches directly from live database
  const fetchDispatches = async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const res = await dispatchService.getAll({ sort: "-createdAt", limit: 1000 });
      const rawData =
        res?.data?.data?.data ||
        res?.data?.data?.docs ||
        res?.data?.data ||
        (Array.isArray(res?.data) ? res.data : []);
      const fetchedList = Array.isArray(rawData) ? rawData : [];

      setDispatches(fetchedList);
    } catch (err) {
      console.error("Failed to fetch dispatch records:", err);
      setDispatches([]);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchDispatches();
  }, []);

  // Consolidate dispatches into order-wise balance rows by SOB No + Product
  const allRows = useMemo(() => {
    const groups = new Map();

    dispatches.forEach((item) => {
      const formattedDate = item.challanDate
        ? new Date(item.challanDate).toLocaleDateString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
          })
        : "-";

      const lines = Array.isArray(item.lines) && item.lines.length > 0 ? item.lines : [];

      if (lines.length > 0) {
        lines.forEach((line, idx) => {
          const sNo = (line.sobNo || item.sobNo || "-").trim();
                    const rawPName = (line.productName || item.product || "-").trim();
          const pName = resolveOfficialProductName(sNo, rawPName);
          const hasSob = sNo && sNo !== "-";

          // Group by SOB No + Product Name globally across all challans
          const groupKey = hasSob
            ? `${sNo.toLowerCase()}____${pName.toLowerCase()}`
            : `${item._id}____${idx}____${pName.toLowerCase()}`;

          const ord = line.ordered != null && line.ordered !== "-" ? Number(line.ordered) : null;
          const disp = line.dispatchQty != null && line.dispatchQty !== "-" ? Number(line.dispatchQty) : null;
          const bal = line.balance != null && line.balance !== "-" ? Number(line.balance) : null;

          let statusText = line.status || "Open";
          let isOverrun = false;

          if (String(line.status || "").toLowerCase().includes("overrun") || String(line.status || "").toLowerCase().includes("extra")) {
            statusText = "Completed (Extra)";
            isOverrun = true;
          } else if (ord != null && ord > 0 && disp != null && disp > ord) {
            statusText = "Completed (Extra)";
            isOverrun = true;
          } else if (line.balance === "-" || line.balance == null) {
            statusText = "Open";
          } else if (ord != null && disp != null && ord > 0 && ord >= disp && ord === disp) {
            statusText = "Completed";
          } else if (ord != null && ord > 0 && bal != null && bal === 0 && disp != null && disp > 0) {
            statusText = "Completed";
          } else if (disp != null && disp > 0 && ord != null && ord > 0 && ord !== disp) {
            statusText = "Partial";
          } else {
            // Nothing known ordered: never called complete
            statusText = /^complete/i.test(line.status || "") && !(ord > 0) ? "Open" : line.status || "Open";
          }

          const lineItem = {
            id: `${item._id}_l${idx}`,
            dispatchId: item._id,
            lineId: line._id || line.id || null,
            challanNo: item.challanNo || "-",
            // Its invoice and delivery (owner 2026-12-21, proof of delivery)
            dispatchStatus: item.dispatchStatus,
            invoiceNo: item.invoiceNo || "",
            deliveredAt: item.deliveredAt || null,
            receivedBy: item.receivedBy || "",
            damaged: Number(line.damagedQty || 0),
            short: Number(line.shortQty || 0),
            date: formattedDate,
            rawDate: item.challanDate || item.createdAt,
            createdAt: item.createdAt || item.challanDate,
            sobNo: sNo,
            poNo: item.poNo || "-",
            client: item.client || "-",
            productName: pName,
            batchNo: line.batchNo || "-",
            ordered: ord != null ? ord : "-",
            orderPoNo: line.orderPoNo || "",
            orderTotalQty: line.orderTotalQty != null && !isNaN(Number(line.orderTotalQty)) ? Number(line.orderTotalQty) : null,
            alreadyDisp: line.alreadyDisp != null && !isNaN(Number(line.alreadyDisp)) ? Number(line.alreadyDisp) : 0,
            produced: line.produced != null && line.produced !== "" ? line.produced : "-",
            dispatched: disp != null ? disp : "-",
            balance: isOverrun && line.balance != null ? (String(line.balance).startsWith("+") ? line.balance : `+${line.balance}`) : (line.balance != null ? line.balance : "-"),
            status: statusText,
            isOverrun,
          };

          if (!groups.has(groupKey)) {
            groups.set(groupKey, {
              sobNo: sNo,
              productName: pName,
              lines: [],
              seenLineKeys: new Set(),
            });
          }
          const groupObj = groups.get(groupKey);
          const lineDedupeKey = `${(lineItem.challanNo || "").trim().toLowerCase()}____${(lineItem.batchNo || "").trim().toLowerCase()}____${lineItem.dispatched}____${lineItem.ordered}`;
          if (!groupObj.seenLineKeys.has(lineDedupeKey)) {
            groupObj.seenLineKeys.add(lineDedupeKey);
            groupObj.lines.push(lineItem);
          }
        });
      } else {
        const groupKey = `item_${item._id}`;
        groups.set(groupKey, {
          sobNo: "-",
          productName: "-",
          lines: [
            {
              id: item._id,
              dispatchId: item._id,
              challanNo: item.challanNo || "-",
              date: formattedDate,
              rawDate: item.challanDate || item.createdAt,
              createdAt: item.createdAt || item.challanDate,
              sobNo: "-",
              poNo: item.poNo || "-",
              client: item.client || "-",
              productName: "-",
              batchNo: "-",
              ordered: "-",
              orderTotalQty: null,
              alreadyDisp: 0,
              produced: "-",
              dispatched: "-",
              balance: "-",
              status: "Open",
              isOverrun: false,
            },
          ],
        });
      }
    });

    const rows = [];
    let gIdx = 0;

    groups.forEach((group) => {
      const lines = group.lines;

      // Sort lines newest first by createdAt
      lines.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

      const latestLine = lines[0];
      const validClient = lines.find((l) => l.client && l.client !== "-")?.client || latestLine.client || "-";
      // PO No: the order's own; the one typed on the challan only when the order has none
      const validPo = lines.find((l) => l.orderPoNo)?.orderPoNo || lines.find((l) => l.poNo && l.poNo !== "-")?.poNo || latestLine.poNo || "-";

      // Group by distinct batch names to prevent multiplying ordered/produced across multiple challans
      const batchMap = new Map();
      lines.forEach((l) => {
        const bKey = (l.batchNo || "-").trim();
        if (!batchMap.has(bKey)) {
          batchMap.set(bKey, []);
        }
        batchMap.get(bKey).push(l);
      });

      let sumOrdered = 0;
      let hasOrdered = false;
      let sumProduced = 0;
      let hasProduced = false;
      let sumDispatched = 0;
      let totalPending = 0;
      let totalOverrun = 0;
      let hasPending = false;
      let hasOverrun = false;

      batchMap.forEach((bLines) => {
        // Distinct batch order quantity
        const ordVal = bLines.find((l) => typeof l.ordered === "number")?.ordered;
        if (typeof ordVal === "number") {
          sumOrdered += ordVal;
          hasOrdered = true;
        }

        // Distinct batch production quantity: each challan kept what was produced by then, so the most of them
        const made = bLines.map((l) => (l.produced == null || l.produced === "-" || l.produced === "" ? NaN : Number(l.produced))).filter((n) => !Number.isNaN(n));
        if (made.length > 0) {
          sumProduced += Math.max(...made);
          hasProduced = true;
        }

        // Cumulative dispatched for this batch across all challans
        const bDisp = bLines.reduce((acc, l) => acc + (typeof l.dispatched === "number" ? l.dispatched : 0), 0);
        sumDispatched += bDisp;
      });

      // Check if original order total quantity was enriched from the Order/SOB
      const knownOrderTotal = lines.find((l) => typeof l.orderTotalQty === "number" && l.orderTotalQty > 0)?.orderTotalQty;
      const totalOrderQty = knownOrderTotal != null ? knownOrderTotal : (hasOrdered && sumOrdered > 0 ? sumOrdered : null);

      if (typeof totalOrderQty === "number" && totalOrderQty > 0) {
        if (sumDispatched > totalOrderQty) {
          totalOverrun = sumDispatched - totalOrderQty;
          hasOverrun = true;
          totalPending = 0;
          hasPending = false;
        } else {
          totalPending = Math.max(0, totalOrderQty - sumDispatched);
          hasPending = totalPending > 0;
          totalOverrun = 0;
          hasOverrun = false;
        }
      } else {
        // Fallback using balance from latest line
        const latestBLine = lines[0];
        const rawBal = latestBLine.balance != null && latestBLine.balance !== "-"
          ? Number(String(latestBLine.balance).replace("+", ""))
          : null;
        if (rawBal != null && !isNaN(rawBal) && rawBal > 0) {
          if (latestBLine.isOverrun) {
            totalOverrun = rawBal;
            hasOverrun = true;
          } else {
            totalPending = rawBal;
            hasPending = true;
          }
        }
      }

      let groupStatus = "Open";
      let groupBalance = "-";
      let groupIsOverrun = false;

      if (hasPending && totalPending > 0) {
        groupIsOverrun = false;
        groupBalance = totalPending;
        groupStatus = sumDispatched > 0 ? "Partial" : "Open";
      } else if (hasOverrun && totalOverrun > 0) {
        groupIsOverrun = true;
        groupBalance = `+${totalOverrun}`;
        groupStatus = "Completed (Extra)";
      } else if (typeof totalOrderQty === "number" && totalOrderQty > 0 && sumDispatched >= totalOrderQty) {
        groupIsOverrun = false;
        groupBalance = 0;
        groupStatus = "Completed";
      } else {
        groupStatus = /^complete/i.test(latestLine.status || "") ? "Open" : latestLine.status || "Open";
        groupBalance = latestLine.balance || "-";
        groupIsOverrun = latestLine.isOverrun || false;
      }

      const uniqueBatches = Array.from(new Set(lines.map((l) => l.batchNo).filter((b) => b && b !== "-")));

      rows.push({
        _id: `g_${gIdx++}_${group.sobNo}`,
        dispatchId: latestLine.dispatchId,
        sobNo: group.sobNo,
        poNo: validPo,
        client: validClient,
        product: group.productName,
        batchNo: uniqueBatches.length > 1
          ? `${uniqueBatches.length} Batches`
          : (uniqueBatches[0] || latestLine.batchNo || "-"),
        batches: lines,
        lines: lines,
        ordered: totalOrderQty != null ? totalOrderQty : (hasOrdered ? sumOrdered : (latestLine.ordered ?? "-")),
        // What went before the latest challan the row names (2026-11-26: it read 0 with 6,000 gone before)
        alreadyDisp: Math.max(0, Number(sumDispatched || 0) - (Number(latestLine.dispatched) || 0)),
        produced: hasProduced ? sumProduced : (latestLine.produced ?? "-"),
        dispatched: sumDispatched,
        challanNo: latestLine.challanNo || "-",
        date: latestLine.date,
        rawDate: latestLine.rawDate,
        createdAt: latestLine.createdAt,
        balance: groupBalance,
        status: groupStatus,
        isOverrun: groupIsOverrun,
      });
    });

    // Sort rows so newest dispatches by createdAt are at the top (Row 1, Page 1)
    rows.sort((a, b) => {
      const timeA = new Date(a.createdAt || 0).getTime() || 0;
      const timeB = new Date(b.createdAt || 0).getTime() || 0;
      return timeB - timeA;
    });

    return rows;
  }, [dispatches, sobProductMap, sobDateMap]);

  // Extract unique clients for the dropdown
  const clientOptions = useMemo(() => {
    const set = new Set();
    allRows.forEach((r) => {
      const full = resolveFullClientName(r.client);
      if (full && full !== "-") set.add(full);
      else if (r.client && r.client !== "-") set.add(r.client);
    });
    return Array.from(set).sort();
  }, [allRows, erpClients]);

  // Filter rows
  const filteredRows = useMemo(() => {
    return allRows.filter((row) => {
      // Client filter
      if (selectedClient !== "all") {
        const full = resolveFullClientName(row.client);
        const matchesRaw = row.client?.toLowerCase() === selectedClient?.toLowerCase();
        const matchesFull = full?.toLowerCase() === selectedClient?.toLowerCase();
        if (!matchesRaw && !matchesFull) {
          return false;
        }
      }

      // Status filter
      if (selectedStatus !== "all") {
        const rowStatus = (row.status || "").toLowerCase();
        if (selectedStatus === "open" && !rowStatus.includes("open")) return false;
        if (selectedStatus === "partial" && !rowStatus.includes("partial")) return false;
        if (selectedStatus === "complete" && !rowStatus.includes("complete")) return false;
        if (selectedStatus === "overrun" && !rowStatus.includes("overrun") && !rowStatus.includes("extra")) return false;
        if (selectedStatus === "not_started" && !rowStatus.includes("not")) return false;
      }

      // Search query filter
      if (searchQuery?.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const full = resolveFullClientName(row.client);
        const match =
          (row.sobNo && row.sobNo.toLowerCase().includes(q)) ||
          (row.poNo && row.poNo.toLowerCase().includes(q)) ||
          (row.client && row.client.toLowerCase().includes(q)) ||
          (full && full.toLowerCase().includes(q)) ||
          (row.product && row.product.toLowerCase().includes(q)) ||
          (row.batchNo && row.batchNo.toLowerCase().includes(q)) ||
          (row.challanNo && row.challanNo.toLowerCase().includes(q)) ||
          (Array.isArray(row.lines) &&
            row.lines.some(
              (l) =>
                (l.challanNo && l.challanNo.toLowerCase().includes(q)) ||
                (l.batchNo && l.batchNo.toLowerCase().includes(q))
            ));
        if (!match) return false;
      }
      return true;
    });
  }, [allRows, selectedClient, selectedStatus, searchQuery, erpClients, sobDateMap]);

  // Pagination
  const totalDocs = filteredRows.length;
  const lastPage = Math.max(1, Math.ceil(totalDocs / limit));
  const paginatedRows = useMemo(() => {
    const start = (page - 1) * limit;
    return filteredRows.slice(start, start + limit);
  }, [filteredRows, page, limit]);

  return (
    <Box display="flex" flexDirection="column" h="100%" p={2}>
      <Helmet>
        <title>Dispatch | Parthoffset</title>
      </Helmet>

      <VStack w="100%" h="100%" minH="0" spacing={2} align="stretch">
        {/* Top Header & Toolbar matching ERP standards */}
        <Flex
          direction={{ base: "column", md: "row" }}
          justify="space-between"
          align={{ base: "flex-start", md: "center" }}
          w="100%"
          px={1}
          py={1}
          gap={2}
        >
          {/* Left: Title matching ERP breadcrumb title styling */}
          <Text
            color="#3F4254"
            fontSize={{ base: "14px", md: "15px" }}
            fontWeight="700"
            whiteSpace="nowrap"
          >
            Order-wise Dispatch Balance
          </Text>

          {/* Right: Dropdowns, Search Input, and New Dispatch Button */}
          <HStack
            spacing={2}
            wrap="wrap"
            align="center"
            justify={{ base: "flex-start", md: "flex-end" }}
          >
            {/* Client Dropdown */}
            <Select
              size="xs"
              borderRadius="md"
              borderColor="#E2E8F0"
              value={selectedClient}
              onChange={(e) => {
                setSelectedClient(e.target.value);
                setPage(1);
              }}
              w={{ base: "100%", sm: "135px" }}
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

            {/* Status Dropdown */}
            <Select
              size="xs"
              borderRadius="md"
              borderColor="#E2E8F0"
              value={selectedStatus}
              onChange={(e) => {
                setSelectedStatus(e.target.value);
                setPage(1);
              }}
              w={{ base: "100%", sm: "120px" }}
              fontSize="xs"
              h="28px"
              bg="white"
              color="#4A5568"
              focusBorderColor="#275B9B"
            >
              <option value="all">Status: All</option>
              <option value="open">Status: Open</option>
              <option value="partial">Partial</option>
              <option value="complete">Complete</option>
              <option value="overrun">Completed (Extra)</option>
            </Select>

            {/* Search Input with search icon */}
            <InputGroup size="xs" w={{ base: "100%", sm: "210px" }}>
              <InputLeftElement pointerEvents="none" h="28px">
                <Icon as={BiSearchAlt} color="#A0AEC0" fontSize="14px" />
              </InputLeftElement>
              <Input
                size="xs"
                h="28px"
                pl="26px"
                borderRadius="md"
                borderColor="#E2E8F0"
                placeholder="Search PO / Product / SO No."
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPage(1);
                }}
                fontSize="xs"
                bg="white"
                focusBorderColor="#275B9B"
              />
            </InputGroup>

            {/* New Dispatch Button */}
            <Button
              size="xs"
              h="28px"
              borderRadius="md"
              bg="#275B9B"
              color="white"
              _hover={{ bg: "#1F487B" }}
              px={3}
              fontSize="xs"
              fontWeight="600"
              leftIcon={<BiPlus />}
              onClick={() => navigate("/admin/dispatch/create")}
            >
              New Dispatch
            </Button>
          </HStack>
        </Flex>

        {/* Standard ERP Table Component */}
        <Box flex="1" w="100%" position="relative" minH="0">
          {isLoading ? (
            <Center h="100%" py={10}>
              <Spinner size="md" color="#275B9B" />
            </Center>
          ) : (
            <TableComponent
              columns={columns}
              data={paginatedRows}
              updateurl=""
              viewurl=""
              deleteurl=""
              selectedRows={selectedRows}
              setSelectedRows={setSelectedRows}
              updatePermission={false}
              deletePermission={false}
              actionsShow={false}
              viewOnlyCondition={true}
              compactActions={true}
              page={page}
              limit={limit}
              moduleName="dispatch"
              showCheckbox={false}
              expandableRows={true}
              isRowExpandable={(row) =>
                // One challan too: its label, delivery, return and cancel are in there
                (Array.isArray(row.lines) && row.lines.some((l) => l.dispatchId)) ||
                (Array.isArray(row.batches) && row.batches.length > 1)
              }
              renderExpandedRow={(row) => <DispatchExpandedBatchTable row={row} onCancel={mayCancel ? setCancelling : null} onReturn={mayReturn ? openReturn : null} onReturns={openReturns} onPack={mayPack ? openPacking : null} onShip={mayPack ? openShipment : null} onDeliver={setDelivering} onLabel={mayLabel ? openLabel : null} />}
            />
          )}
        </Box>

        {/* Standard ERP Pagination Bar */}
        <Pagination
          page={page}
          setPage={setPage}
          lastPage={lastPage}
          totalDocs={totalDocs}
          limit={limit}
          setLimit={setLimit}
        />
      </VStack>
      {delivering && (
        <DeliveryDialog dispatchId={delivering.dispatchId} challanNo={delivering.challanNo} mayEdit={mayDeliver} onClose={() => setDelivering(null)} onChanged={() => fetchDispatches(true)} />
      )}
      {returning && (
        <FieldsDialog isOpen onClose={() => setReturning(null)} title={`Customer return on challan ${returning.challanNo}`} testId="customer-return" busy={cancelBusy} saveLabel="Record return"
          prompt="The pieces come back into quarantine as their order's blocked stock; the order counts them as not dispatched. QC decides them on Manufacturing › Rejected Goods: good again, rework or scrap."
          initial={{ reasonCode: "" }}
          fields={[
            ...returning.info.lines.filter((l) => l.returnable > 0).map((l) => ({ key: `q_${l.lineId}`, label: `${l.orderNo} · ${l.productName} (up to ${l.returnable})`, type: "number", min: 0, max: l.returnable, whole: true })),
            { key: "reasonCode", label: "Reason", type: "select", required: true, options: (returning.info.reasons || []).map((r) => [r.code, r.label]) },
            { key: "note", label: "Note", type: "textarea" },
          ]}
          check={(v) => {
            const any = returning.info.lines.some((l) => Number(v[`q_${l.lineId}`]) > 0);
            const needsNote = (returning.info.reasons || []).find((r) => r.code === v.reasonCode)?.needsNote;
            return !any ? "How many pieces came back?" : needsNote && !String(v.note ?? "").trim() ? "Say what it is (a note)" : "";
          }}
          onSave={async (v) => {
            const lines = returning.info.lines.filter((l) => Number(v[`q_${l.lineId}`]) > 0).map((l) => ({ lineId: l.lineId, quantity: Number(v[`q_${l.lineId}`]) }));
            if (await act(() => apiClient.post(`/dispatch/${returning.dispatchId}/returns`, { reasonCode: v.reasonCode, note: v.note, lines }), { title: "Return recorded", message: `${lines.reduce((t, l) => t + l.quantity, 0)} pieces back on challan ${returning.challanNo}, in quarantine` }, "Not recorded")) {
              setReturning(null);
              fetchDispatches(true);
            }
          }} />
      )}
      {returnsOf && (
        <ErpDialog isOpen onClose={() => setReturnsOf(null)} title={`Returns on challan ${returnsOf.challanNo}`} testId="customer-returns" showSave={false} cancelLabel="Close"
          prompt="Pieces the customer sent back against this challan. A posted return is cancelled with a reason while its pieces are still in quarantine.">
          {returnsOf.returns.length === 0 ? (
            <Text fontSize="sm" color="gray.600">No returns on this challan.</Text>
          ) : (
            <Table size="sm" variant="simple">
              <Thead><Tr><Th>Return</Th><Th>Date</Th><Th>Reason</Th><Th isNumeric>Pieces</Th><Th>Status</Th><Th /></Tr></Thead>
              <Tbody>
                {returnsOf.returns.map((r) => (
                  <Tr key={r._id ?? r.id}>
                    <Td fontSize="12px" fontWeight="600">{r.number}</Td>
                    <Td fontSize="12px">{r.returnDate}</Td>
                    <Td fontSize="12px">{r.reason}{r.note ? `: ${r.note}` : ""}</Td>
                    <Td fontSize="12px" isNumeric>{r.quantity}</Td>
                    <Td fontSize="12px"><Badge colorScheme={r.status === "cancelled" ? "gray" : "green"}>{r.status === "cancelled" ? "Cancelled" : "Posted"}</Badge></Td>
                    <Td>{mayReturn && r.status !== "cancelled" && <Text as="button" type="button" fontSize="11px" color="red.600" textDecoration="underline" onClick={() => setCancellingReturn(r)} data-testid={`return-cancel-${r.number}`}>Cancel return…</Text>}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          )}
        </ErpDialog>
      )}
      <ReasonDialog isOpen={!!cancellingReturn} title={`Cancel ${cancellingReturn?.number}?`} prompt="Its pieces leave quarantine again, and its order counts them as dispatched."
        placeholder="Why (e.g. entered on the wrong challan)" confirmLabel="Cancel return" colorScheme="red" closeLabel="Keep it" busy={cancelBusy}
        onConfirm={async (reason) => {
          const r = cancellingReturn;
          await act(() => apiClient.post(`/dispatch/returns/${r._id ?? r.id}/cancel`, { reason }), { title: "Return cancelled", message: `${r.number} is cancelled: its pieces left quarantine again` }, "Return not cancelled", { rethrow: true });
          setCancellingReturn(null);
          await openReturns(returnsOf);
          fetchDispatches(true);
        }}
        onClose={() => setCancellingReturn(null)} />
      <ReasonDialog isOpen={!!cancelling} title={`Cancel challan ${cancelling?.challanNo}?`} prompt="Its pieces go back into the finished goods store, and its order is open for dispatch again."
        placeholder="Why (e.g. the vehicle did not leave)" confirmLabel="Cancel dispatch" colorScheme="red" closeLabel="Keep it" busy={cancelBusy}
        onConfirm={async (reason) => {
          await act(() => apiClient.post(`/dispatch/${cancelling.dispatchId}/cancel`, { reason }), { title: "Dispatch cancelled", message: `Challan ${cancelling.challanNo} is cancelled: its pieces are back in finished goods` }, "Not cancelled", { rethrow: true });
          setCancelling(null);
          fetchDispatches(true);
        }}
        onClose={() => setCancelling(null)} />
    </Box>
  );
}
