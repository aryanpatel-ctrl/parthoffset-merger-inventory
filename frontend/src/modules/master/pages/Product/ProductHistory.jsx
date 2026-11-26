//ProductHistory.jsx//
import React, { useState } from "react";
import { Button, HStack, Text, Box, VStack } from "@chakra-ui/react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import { BiArrowBack } from "react-icons/bi";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// A rate shows 2 to 4 decimals (the rate has up to 4: 0.185 stays 0.185)
const rateText = (n) => Number(n).toFixed(Math.max(2, Math.min(4, (String(n).split(".")[1] || "").length)));

export default function ProductHistory() {
  const navigate = useNavigate();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([]);

  // Format timestamp into DD/MM/YYYY, hh:mm A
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
    } catch (err) {
      return "-";
    }
  };

  return (
    <>
      <Helmet>
        <title>Product History | Parthoffset</title>
      </Helmet>
      <ListingLayout
        extraButtonsLeft={
          <Button
            size="xs"
            leftIcon={<BiArrowBack />}
            onClick={() => navigate("/admin/product")}
            bg="#275B9B"
            color="white"
            _hover={{ bg: "#1e477a" }}
            fontWeight="600"
            px={3}
            h="30px"
            fontSize="12px"
            borderRadius="md"
          >
            Back to Products
          </Button>
        }
        columns={[
          {
            name: "Date & Time",
            value: "createdAt",
            render: (row) => formatDateTime(row.createdAt),
          },
          {
            name: "Product Name",
            value: "productName",
            render: (row) => row.productName || "-",
          },
          {
            name: "Rate",
            value: "newRate",
            render: (row) => {
              const hasOld = row.oldRate !== null && row.oldRate !== undefined && row.oldRate !== "" && !isNaN(Number(row.oldRate));
              const hasNew = row.newRate !== null && row.newRate !== undefined && row.newRate !== "" && !isNaN(Number(row.newRate));
              const oldStr = hasOld ? rateText(row.oldRate) : null;
              const newStr = hasNew ? rateText(row.newRate) : "-";

              if (hasOld && hasNew && Number(row.oldRate) !== Number(row.newRate)) {
                return (
                  <HStack spacing={1.5} align="center">
                    <Text as="span" color="gray.500" textDecoration="line-through" fontSize="11px">
                      {oldStr}
                    </Text>
                    <Text as="span" color="blue.500" fontWeight="bold">➔</Text>
                    <Text as="span" color="green.600" fontWeight="bold" fontSize="12px">
                      {newStr}
                    </Text>
                  </HStack>
                );
              }
              return newStr;
            },
          },
          {
            name: "GSM",
            value: "newGsm",
            render: (row) => {
              const hasOld = row.oldGsm !== null && row.oldGsm !== undefined && row.oldGsm !== "";
              const hasNew = row.newGsm !== null && row.newGsm !== undefined && row.newGsm !== "";
              const oldStr = hasOld ? row.oldGsm : null;
              const newStr = hasNew ? row.newGsm : "-";

              if (hasOld && hasNew && String(row.oldGsm) !== String(row.newGsm)) {
                return (
                  <HStack spacing={1.5} align="center">
                    <Text as="span" color="gray.500" textDecoration="line-through" fontSize="11px">
                      {oldStr}
                    </Text>
                    <Text as="span" color="blue.500" fontWeight="bold">➔</Text>
                    <Text as="span" color="purple.600" fontWeight="bold" fontSize="12px">
                      {newStr}
                    </Text>
                  </HStack>
                );
              }
              return newStr;
            },
          },
          {
            name: "Reason",
            value: "reason",
            width: "250px",
            minW: "200px",
            render: (row) => {
              const elements = [];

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

              if (row.rateChanged && row.rateReason) {
                const effStr = formatDateOnly(row.rateEffectiveDate);
                elements.push(
                  <Box key="rate-reason">
                    <Text fontSize="11px" fontWeight="600" color="blue.700" lineHeight="1.3">
                      <Text as="span" fontWeight="bold" color="gray.700">Rate: </Text>
                      {row.rateReason}
                    </Text>
                    {effStr && (
                      <Text fontSize="10px" color="gray.500" lineHeight="1.2">
                        Eff: {effStr}
                      </Text>
                    )}
                  </Box>
                );
              }

              if (row.gsmChanged && row.gsmReason) {
                const effStr = formatDateOnly(row.gsmEffectiveDate);
                elements.push(
                  <Box key="gsm-reason" mt={elements.length > 0 ? 1 : 0}>
                    <Text fontSize="11px" fontWeight="600" color="purple.700" lineHeight="1.3">
                      <Text as="span" fontWeight="bold" color="gray.700">GSM: </Text>
                      {row.gsmReason}
                    </Text>
                    {effStr && (
                      <Text fontSize="10px" color="gray.500" lineHeight="1.2">
                        Eff: {effStr}
                      </Text>
                    )}
                  </Box>
                );
              }

              if (elements.length === 0) {
                return <Text fontSize="12px" color="gray.400">-</Text>;
              }

              return <VStack align="start" spacing={0.5}>{elements}</VStack>;
            },
          },
          {
            name: "Changed From",
            value: "source",
            width: "200px",
            minW: "170px",
            render: (row) => {
              const elements = [];

              if (row.rateChanged) {
                const src = row.rateSource || "Product Master";
                const ref = row.rateRef ? ` (${row.rateRef})` : "";
                elements.push(
                  <Box key="rate-src">
                    <Text fontSize="11px" fontWeight="600" color="blue.700" lineHeight="1.3">
                      <Text as="span" fontWeight="bold" color="gray.700">Rate: </Text>
                      {src}{ref}
                    </Text>
                  </Box>
                );
              }

              if (row.gsmChanged) {
                const src = row.gsmSource || "Product Master";
                const ref = row.gsmRef ? ` (${row.gsmRef})` : "";
                elements.push(
                  <Box key="gsm-src" mt={elements.length > 0 ? 1 : 0}>
                    <Text fontSize="11px" fontWeight="600" color="purple.700" lineHeight="1.3">
                      <Text as="span" fontWeight="bold" color="gray.700">GSM: </Text>
                      {src}{ref}
                    </Text>
                  </Box>
                );
              }

              if (elements.length === 0) {
                return <Text fontSize="12px" color="gray.400">-</Text>;
              }

              return <VStack align="start" spacing={0.5}>{elements}</VStack>;
            },
          },
          {
            name: "Changed By",
            value: "userName",
            render: (row) => row.userName || "Unknown",
          },
        ]}
        url={`${serverUrl}/product/rate-gsm-history`}
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        searchFields={["productName", "productCode", "userName", "rate", "gsm", "rateReason", "gsmReason", "rateSource", "gsmSource", "rateRef", "gsmRef"]}
        filters={filters}
        setFilters={setFilters}
        createPermission={false}
        updatePermission={false}
        deletePermission={false}
        viewPermission={false}
        showCheckbox={false}
        actionsShow={false}
        moduleName="productHistory"
      />
    </>
  );
}
