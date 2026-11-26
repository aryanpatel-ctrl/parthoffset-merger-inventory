//Product.jsx//
import { useState, useEffect } from "react";
import {
  HStack,
  Text,
  Box,
  VStack,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Spinner,
} from "@chakra-ui/react";
import { useNavigate } from "react-router-dom";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import ActiveInactiveTabs from "../../../../Admin/components/ActiveInactiveTabs";
import { Helmet } from "react-helmet";
import ProductUpdateForm from "./ProductUpdateForm";
import ActivateRowButton from "../../../../Admin/components/ActivateRowButton";
import { productService } from "../../../../api/services";
import apiClient from "../../../../api/client";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// A rate shows 2 to 4 decimals (the rate has up to 4: 0.185 stays 0.185)
const rateText = (n) => Number(n).toFixed(Math.max(2, Math.min(4, (String(n).split(".")[1] || "").length)));

function ProductHistoryExpandedRow({ row, navigate }) {
  const [history, setHistory] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [totalDocs, setTotalDocs] = useState(0);

  useEffect(() => {
    let isMounted = true;
    const fetchHistory = async () => {
      try {
        setLoading(true);
        setError(null);
        const res = await apiClient.get(`/product/rate-gsm-history?productId=${row._id}&limit=all`);
        if (isMounted) {
          if (res?.data?.data || res?.data) {
            const items = res.data?.data?.data || res.data?.data || res.data || [];
            setHistory(Array.isArray(items) ? items : []);
            setTotalDocs(res.data?.data?.totalDocs || res.data?.totalDocs || items.length);
          } else {
            setHistory([]);
            setTotalDocs(0);
          }
        }
      } catch (err) {
        if (isMounted) {
          setError(err?.message || "Failed to load product history");
        }
      } finally {
        if (isMounted) {
          setLoading(false);
        }
      }
    };

    if (row?._id) {
      fetchHistory();
    }

    return () => {
      isMounted = false;
    };
  }, [row?._id]);

  const formatDateTime = (dateStr) => {
    if (!dateStr) return "-";
    try {
      const d = new Date(dateStr);
      if (isNaN(d.getTime())) return "-";
      const day = String(d.getDate()).padStart(2, "0");
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const year = d.getFullYear();
      let hours = d.getHours();
      const minutes = String(d.getMinutes()).padStart(2, "0");
      const ampm = hours >= 12 ? "PM" : "AM";
      hours = hours % 12;
      hours = hours ? hours : 12;
      const formattedHours = String(hours).padStart(2, "0");
      return `${day}/${month}/${year}, ${formattedHours}:${minutes} ${ampm}`;
    } catch (e) {
      return "-";
    }
  };

  const formatDateOnly = (dStr) => {
    if (!dStr) return "";
    try {
      const d = new Date(dStr);
      if (isNaN(d.getTime())) return "";
      const day = String(d.getDate()).padStart(2, "0");
      const month = String(d.getMonth() + 1).padStart(2, "0");
      const year = d.getFullYear();
      return `${day}/${month}/${year}`;
    } catch (e) {
      return "";
    }
  };

  if (loading) {
    return (
      <Box p={4} bg="#F8FAFC" textAlign="center">
        <HStack justify="center" spacing={2}>
          <Spinner size="sm" color="#275B9B" />
          <Text fontSize="xs" color="gray.600">Loading Rate & GSM History...</Text>
        </HStack>
      </Box>
    );
  }

  if (error) {
    return (
      <Box p={3} bg="red.50" color="red.600" fontSize="xs" borderRadius="md">
        {error}
      </Box>
    );
  }

  if (!history || history.length === 0) {
    return (
      <Box p={3} bg="#F8FAFC" color="gray.500" fontSize="xs" textAlign="center" fontStyle="italic">
        No rate or GSM change history recorded for this product.
      </Box>
    );
  }

  return (
    <Box p={3} bg="#F8FAFC" borderTop="1px solid #E2E8F0" borderBottom="1px solid #E2E8F0">
      <HStack justify="space-between" mb={2} px={1}>
        <Text fontSize="xs" fontWeight="bold" color="#275B9B">
          Recent Rate & GSM History ({row.productCode})
          {history.length > 0 && (
            <Text as="span" ml={2} fontWeight="normal" color="gray.500">
              ({history.length} {history.length === 1 ? "entry" : "entries"})
            </Text>
          )}
        </Text>
      </HStack>

      <Box
        maxH="380px"
        overflowY="auto"
        borderRadius="md"
        border="1px solid #CBD5E1"
        bg="white"
        sx={{
          scrollbarWidth: "thin",
          scrollbarColor: "#64748B #EDF2F7",
          "&::-webkit-scrollbar": { width: "8px" },
          "&::-webkit-scrollbar-track": {
            bg: "#EDF2F7",
            borderRadius: "4px",
            borderLeft: "1px solid #E2E8F0",
          },
          "&::-webkit-scrollbar-thumb": {
            bg: "#64748B",
            borderRadius: "4px",
          },
          "&::-webkit-scrollbar-thumb:hover": {
            bg: "#475569",
          },
        }}
      >
        <Table size="sm" variant="simple" bg="white">
          <Thead bg="#EDF2F7" position="sticky" top={0} zIndex={1} boxShadow="0 1px 2px rgba(0,0,0,0.06)">
            <Tr>
              <Th fontSize="10px" py={1.5} color="gray.700" bg="#EDF2F7">Date & Time</Th>
              <Th fontSize="10px" py={1.5} color="gray.700" bg="#EDF2F7">Rate</Th>
              <Th fontSize="10px" py={1.5} color="gray.700" bg="#EDF2F7">GSM</Th>
              <Th fontSize="10px" py={1.5} color="gray.700" bg="#EDF2F7">Reason</Th>
              <Th fontSize="10px" py={1.5} color="gray.700" bg="#EDF2F7">Changed From</Th>
              <Th fontSize="10px" py={1.5} color="gray.700" bg="#EDF2F7">Changed By</Th>
            </Tr>
          </Thead>
          <Tbody>
            {history.map((h, rowIndex) => {
              const hasOldRate = h.oldRate !== null && h.oldRate !== undefined && h.oldRate !== "" && !isNaN(Number(h.oldRate));
              const hasNewRate = h.newRate !== null && h.newRate !== undefined && h.newRate !== "" && !isNaN(Number(h.newRate));
              const oldRateStr = hasOldRate ? rateText(h.oldRate) : null;
              const newRateStr = hasNewRate ? rateText(h.newRate) : "-";

              const hasOldGsm = h.oldGsm !== null && h.oldGsm !== undefined && h.oldGsm !== "";
              const hasNewGsm = h.newGsm !== null && h.newGsm !== undefined && h.newGsm !== "";
              const oldGsmStr = hasOldGsm ? h.oldGsm : null;
              const newGsmStr = hasNewGsm ? h.newGsm : "-";

              const reasons = [];
              if (h.rateChanged && h.rateReason) {
                const eff = formatDateOnly(h.rateEffectiveDate);
                reasons.push(
                  <Box key="r">
                    <Text fontSize="10px" color="blue.700" fontWeight="600">
                      <Text as="span" fontWeight="bold" color="gray.700">Rate: </Text>{h.rateReason}
                    </Text>
                    {eff && <Text fontSize="9px" color="gray.500">Eff: {eff}</Text>}
                  </Box>
                );
              }
              if (h.gsmChanged && h.gsmReason) {
                const eff = formatDateOnly(h.gsmEffectiveDate);
                reasons.push(
                  <Box key="g">
                    <Text fontSize="10px" color="purple.700" fontWeight="600">
                      <Text as="span" fontWeight="bold" color="gray.700">GSM: </Text>{h.gsmReason}
                    </Text>
                    {eff && <Text fontSize="9px" color="gray.500">Eff: {eff}</Text>}
                  </Box>
                );
              }

              const sources = [];
              if (h.rateChanged) {
                const src = h.rateSource || "Product Master";
                const ref = h.rateRef ? ` (${h.rateRef})` : "";
                sources.push(
                  <Box key="r-src">
                    <Text fontSize="10px" color="blue.700" fontWeight="600">
                      <Text as="span" fontWeight="bold" color="gray.700">Rate: </Text>{src}{ref}
                    </Text>
                  </Box>
                );
              }
              if (h.gsmChanged) {
                const src = h.gsmSource || "Product Master";
                const ref = h.gsmRef ? ` (${h.gsmRef})` : "";
                sources.push(
                  <Box key="g-src">
                    <Text fontSize="10px" color="purple.700" fontWeight="600">
                      <Text as="span" fontWeight="bold" color="gray.700">GSM: </Text>{src}{ref}
                    </Text>
                  </Box>
                );
              }


              return (
                <Tr key={h._id || rowIndex}>
                  <Td fontSize="11px" py={1.5}>{formatDateTime(h.createdAt)}</Td>
                  <Td fontSize="11px" py={1.5}>
                    {hasOldRate && hasNewRate && Number(h.oldRate) !== Number(h.newRate) ? (
                      <HStack spacing={1}>
                        <Text as="span" color="gray.400" textDecoration="line-through" fontSize="10px">{oldRateStr}</Text>
                        <Text as="span" color="blue.500" fontSize="10px">➔</Text>
                        <Text as="span" color="green.600" fontWeight="bold">{newRateStr}</Text>
                      </HStack>
                    ) : (
                      newRateStr
                    )}
                  </Td>
                  <Td fontSize="11px" py={1.5}>
                    {hasOldGsm && hasNewGsm && String(h.oldGsm) !== String(h.newGsm) ? (
                      <HStack spacing={1}>
                        <Text as="span" color="gray.400" textDecoration="line-through" fontSize="10px">{oldGsmStr}</Text>
                        <Text as="span" color="blue.500" fontSize="10px">➔</Text>
                        <Text as="span" color="purple.600" fontWeight="bold">{newGsmStr}</Text>
                      </HStack>
                    ) : (
                      newGsmStr
                    )}
                  </Td>
                  <Td fontSize="11px" py={1.5}>
                    {reasons.length > 0 ? (
                      <VStack align="start" spacing={0.5}>{reasons}</VStack>
                    ) : (
                      <Text color="gray.400">-</Text>
                    )}
                  </Td>
                  <Td fontSize="11px" py={1.5}>
                    {sources.length > 0 ? (
                      <VStack align="start" spacing={0.5}>{sources}</VStack>
                    ) : (
                      <Text color="gray.400">-</Text>
                    )}
                  </Td>
                  <Td fontSize="11px" py={1.5}>{h.userName || "Unknown"}</Td>
                </Tr>
              );
            })}
          </Tbody>
        </Table>
      </Box>
    </Box>
  );
}

export default function Product() {
  const { permission } = useUser();
  const navigate = useNavigate();

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "inactive" ? { status: { $ne: 1 } } : {};

  return (
    <>
      <Helmet>
        <title>Product | Parthoffset</title>
      </Helmet>
      <ListingLayout
        moduleName="product"
        status={statusTab === "inactive" ? "deleted" : "all"}
        preFilters={preFilters}
        expandableRows={true}
        renderExpandedRow={(row) => <ProductHistoryExpandedRow row={row} navigate={navigate} />}
        extraButtons={<ActiveInactiveTabs tab={statusTab} onTab={setStatusTab} testId="product-tabs" />}
        columns={[
          { name: "Product ID", value: "productCode", width: "110px", minW: "110px" },
          { 
            name: "Product Name", 
            value: "productName", 
            width: "250px",
            minW: "220px",
            render: (row) => (
              <Text 
                noOfLines={2} 
                style={{ whiteSpace: "normal", wordBreak: "break-word", lineHeight: "1.3" }}
              >
                {row.productName || "-"}
              </Text>
            )
          },
          { 
            name: "Client Name", 
            value: ["client", "clientName"], 
            width: "220px",
            minW: "180px",
            render: (row) => (
              <Text 
                noOfLines={2} 
                style={{ whiteSpace: "normal", wordBreak: "break-word", lineHeight: "1.3" }}
              >
                {row.client?.clientName || "-"}
              </Text>
            )
          },
          { name: "Category", value: ["category", "name"], width: "110px", minW: "110px" },
          { 
            name: "Rate", 
            value: "rate",
            width: "80px",
            minW: "80px",
            render: (row) => (row.rate !== null && row.rate !== undefined && row.rate !== "" && !isNaN(Number(row.rate)) ? rateText(row.rate) : "-")
          },
          { name: "GSM", value: "gsm", width: "70px", minW: "70px" },
          { name: "Size", value: "size", width: "100px", minW: "100px" },
          { name: "Art Work", value: "artWork", width: "110px", minW: "110px" },
          { name: "Status", value: "status", width: "90px", minW: "90px" },
        ]}
        url={`${serverUrl}/product/?join=category,client`}
        updateurl={"/product/update"}
        createurl={"/product/create"}
        deleteurl={`${serverUrl}/product`}
        deleteMessage={
          "This product will be deactivated and can no longer be chosen on new orders. Do you want to proceed?"
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["productCode", "productName", "client.clientName", "category.name", "gsm", "size", "artWork", "rate"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        createPermission={permission?.includes("product_create")}
        updatePermission={permission?.includes("product_update")}
        deletePermission={permission?.includes("product_update")}
        viewPermission={true}
        ViewComponent={ProductUpdateForm}
        hideDeleteCondition={(row) => Number(row.status) !== 1}
        renderExtraActions={(row) =>
          Number(row.status) === 0 && permission?.includes("product_update") ? (
            <ActivateRowButton row={row} noun="Product" activate={(id) => productService.update(id, { status: 1 })} onDone={() => setReload((n) => n + 1)} />
          ) : null
        }
      />
    </>
  );
}
