import { useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { wrapColumnsForReport } from "../reportHelpers";
import {
  Box,
  Button,
  FormControl,
  FormErrorMessage,
  Heading,
  HStack,
  InputGroup,
  InputRightElement,
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  ModalCloseButton,
  Text,
  Avatar,
  VStack,
  Flex,
} from "@chakra-ui/react";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function OrderReceivedreport() {
  const [viewingRecord, setViewingRecord] = useState(null);

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const today = getToday();
  const [errors, setErrors] = useState({});
  const [statusTab, setStatusTab] = useState("pending");

  const preFilters = {};
  if (statusTab === "deleted") {
    preFilters.status = 2;
  } else if (statusTab === "pending") {
    preFilters.status = 1;
    preFilters.orderReceivedStatus = { $nin: ["complete", "done", "Done", "Complete"] };
  } else if (statusTab === "completed") {
    preFilters.status = 1;
    preFilters.orderReceivedStatus = { $in: ["complete", "done", "Done", "Complete"] };
  }

  // ✅ Re-apply filters on mount if they exist in sessionStorage
  useEffect(() => {
    if (fromDate || toDate || query) {
      handleSearch();
    }
  }, []);

  const validateDates = () => {
    const newErrors = {};
    if (fromDate > today) newErrors.fromDate = "Future dates are not allowed.";
    if (toDate > today) newErrors.toDate = "Future dates are not allowed.";

    if (fromDate && !toDate) {
      newErrors.toDate = "To Date is required.";
    }

    if (fromDate && toDate && fromDate > toDate) {
      newErrors.toDate = "To Date cannot be earlier than From Date.";
    }

    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return false;
    }
    setErrors({});
    return true;
  };

  const handleSearch = () => {
    if (!validateDates()) return;

    const newFilters = [];
    if (fromDate && toDate) {
      newFilters.push({
        columnName: "date",
        searchType: "between",
        searchValue: `${fromDate},${toDate}`,
      });
    } else if (fromDate) {
      newFilters.push({
        columnName: "date",
        searchType: "gte",
        searchValue: fromDate,
      });
    } else if (toDate) {
      newFilters.push({
        columnName: "date",
        searchType: "lte",
        searchValue: toDate,
      });
    }

    setFilters(newFilters);
    setReload((prev) => prev + 1);
  };

  const handleClearFilters = () => {
    setFromDate("");
    setToDate("");
    setQuery("");
    setFilters([]);
    setErrors({});
    setReload((prev) => prev + 1);
  };

  const handleDownload = async () => {
    if (!validateDates()) return;
    try {
      const queryParams = new URLSearchParams();
      if (fromDate) queryParams.append("fromDate", fromDate);
      if (toDate) queryParams.append("toDate", toDate);
      if (statusTab) queryParams.append("status", statusTab);

      const token = localStorage.getItem("admin_accessToken");
      if (!token) {
        alert("You are not logged in. Please log in again.");
        return;
      }

      const response = await fetch(
        `${serverUrl}/order-received-download/order-received?${queryParams.toString()}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );



      if (!response.ok) {
        throw new Error("Failed to download report");
      }

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "OrderReceivedReport.xlsx";
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (error) {
      console.error("Download failed:", error);
      alert("Error downloading report");
    }
  };

  const fromDateRef = useRef(null);
  const toDateRef = useRef(null);

  return (
    <Flex direction="column" h="100%" minH="0">
      <Helmet>
        <title>Order Received Report | Parthoffset</title>
      </Helmet>


      {/* Header Section */}
      <Box
        p={4}
        bg="white"
        borderRadius="xl"
        boxShadow="sm"
        mb={2}
        flexShrink={0}
        position="sticky"
        top={0}
        zIndex={5}
      >
        {/* <Heading size="md" mb={4}>
          Order Received Report
        </Heading> */}

        <HStack spacing={4} align="flex-start" wrap="wrap">
          <FormControl maxW="160px" isInvalid={!!errors.fromDate}>
            <CustomFormLabel>From Date</CustomFormLabel>
            <InputGroup size="sm">
              <InputMask
                mask="99/99/9999"
                value={toDisplayDate(fromDate)}
                onChange={(e) => {
                  const stateVal = toStateDate(e.target.value);
                  setFromDate(stateVal);
                  setErrors({ ...errors, fromDate: "" });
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
                        fromDateRef.current?.showPicker();
                      }
                    }}
                  />
                )}
              </InputMask>
              <InputRightElement h="1.5rem" pr={1} cursor="pointer" onClick={() => fromDateRef.current?.showPicker()}>
                <CalendarIcon color="gray.500" fontSize="0.75rem" />
                <input
                  type="date"
                  ref={fromDateRef}
                  tabIndex={-1}
                  value={fromDate}
                  max={today}
                  onChange={(e) => {
                    setFromDate(e.target.value);
                    setErrors({ ...errors, fromDate: "" });
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    opacity: 0,
                    width: "100%",
                    height: "100%",
                    pointerEvents: "none",
                  }}
                />
              </InputRightElement>
            </InputGroup>
            <FormErrorMessage style={{ fontSize: "0.65rem" }}>
              {errors.fromDate}
            </FormErrorMessage>
          </FormControl>

          <FormControl maxW="160px" isInvalid={!!errors.toDate}>
            <CustomFormLabel>To Date</CustomFormLabel>
            <InputGroup size="sm">
              <InputMask
                mask="99/99/9999"
                value={toDisplayDate(toDate)}
                onChange={(e) => {
                  const stateVal = toStateDate(e.target.value);
                  setToDate(stateVal);
                  setErrors({ ...errors, toDate: "" });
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
                        toDateRef.current?.showPicker();
                      }
                    }}
                  />
                )}
              </InputMask>
              <InputRightElement h="1.5rem" pr={1} cursor="pointer" onClick={() => toDateRef.current?.showPicker()}>
                <CalendarIcon color="gray.500" fontSize="0.75rem" />
                <input
                  type="date"
                  ref={toDateRef}
                  tabIndex={-1}
                  value={toDate}
                  max={today}
                  onChange={(e) => {
                    setToDate(e.target.value);
                    setErrors({ ...errors, toDate: "" });
                  }}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    opacity: 0,
                    width: "100%",
                    height: "100%",
                    pointerEvents: "none",
                  }}
                />
              </InputRightElement>
            </InputGroup>
            <FormErrorMessage style={{ fontSize: "0.65rem" }}>
              {errors.toDate}
            </FormErrorMessage>
          </FormControl>

          <HStack spacing={3} pt={5}>
            <Button
              colorScheme="blue"
              onClick={handleSearch}
              isDisabled={!fromDate || !toDate}
              style={{ height: "1.7rem", fontSize: "0.75rem" }}
            >
              Search
            </Button>
            <Button
              colorScheme="gray"
              variant="outline"
              onClick={handleClearFilters}
              isDisabled={!fromDate || !toDate}
              style={{ height: "1.7rem", fontSize: "0.75rem" }}
            >
              Reset
            </Button>
            <Button
              colorScheme="gray"
              onClick={handleDownload}
              style={{ height: "1.7rem", fontSize: "0.75rem" }}
            >
              Download
            </Button>
          </HStack>
        </HStack>
      </Box>

      {/* Listing Layout */}
      <Box flex="1" minH="0">
        <ListingLayout
        status={statusTab === "deleted" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={
          <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B">
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "pending" ? "white" : "transparent"}
              color={statusTab === "pending" ? "#FFA800" : "gray.600"}
              boxShadow={statusTab === "pending" ? "xs" : "none"}
              onClick={() => setStatusTab("pending")}
              _hover={{ bg: statusTab === "pending" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Pending
            </Button>
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "completed" ? "white" : "transparent"}
              color={statusTab === "completed" ? "#1BC5BD" : "gray.600"}
              boxShadow={statusTab === "completed" ? "xs" : "none"}
              onClick={() => setStatusTab("completed")}
              _hover={{ bg: statusTab === "completed" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Completed
            </Button>
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "deleted" ? "white" : "transparent"}
              color={statusTab === "deleted" ? "#E53E3E" : "gray.600"}
              boxShadow={statusTab === "deleted" ? "xs" : "none"}
              onClick={() => setStatusTab("deleted")}
              _hover={{ bg: statusTab === "deleted" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Deleted
            </Button>
          </HStack>
        }
        columns={wrapColumnsForReport([
          { name: "Order No", value: "orderNo" },
          { name: "Date", value: "date", render: (row) => formatDate(row.date) },
          { name: "Client", value: ["client", "clientName"] },
          {
            name: "Product",
            sortValue: ["product", "productName"],
            render: (row) => {
              const productNames = (row.products || [])
                .map(p => p.productName)
                .filter(Boolean);
              if (productNames.length > 0) {
                return productNames.join(", ");
              }
              return row.product?.productName || "-";
            }
          },
          { name: "PO", value: "poNo" },
          { name: "Category", value: ["category", "name"] },
          { name: "Qty", value: "totalQuantity" },
          { name: "Order Received Status", value: "orderReceivedStatus" },
          { name: "Status", value: "status" },

        ])}
        url={`${serverUrl}/order-received?join=client,product,category,products,updatedBy`}
        updateurl={"/order-received/update"}
        createurl={"/order-received/create"}
        deleteurl={`${serverUrl}/order-received`}
        deleteMessage="Deleting this order received will cause errors in the backend. Do you want to proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        actionsShow={false}
        query={query}
        setQuery={setQuery}
        status={statusTab}
        showStatus={true}
        filters={filters}
        setFilters={setFilters}
        searchFields={["orderNo", "poNo", "date", "orderReceivedStatus", "client.clientName", "client.clientCode", "product.productName", "products.productName", "category.name"]}
        moduleName="OrderReceivedReport"
      />
      </Box>

      {/* Cancellation Details Modal */}
      {renderViewModal()}
    </Flex>
  );

  function renderViewModal() {
    if (!viewingRecord) return null;

    const rawReason = viewingRecord.cancelReason || viewingRecord.reason;
    const cancelReason =
      rawReason && String(rawReason).trim() && String(rawReason).trim() !== "No reason provided"
        ? String(rawReason).trim()
        : "No reason specified";

    const cancelledByUser = viewingRecord.updatedBy;
    const cancelledByName = cancelledByUser
      ? cancelledByUser.name || cancelledByUser.userName || cancelledByUser.email
      : "System / Unknown";

    const photoUrl = import.meta.env.VITE_PHOTO_URL;
    const avatarUrl = cancelledByUser?.profileImage
      ? `${photoUrl}/${cancelledByUser.profileImage}`
      : undefined;

    const cancelledAtStr = viewingRecord.updatedAt
      ? new Date(viewingRecord.updatedAt).toLocaleString("en-IN", {
          day: "2-digit",
          month: "short",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
          hour12: false,
        })
      : "-";

    return (
      <Modal isOpen={viewingRecord !== null} onClose={() => setViewingRecord(null)} isCentered size="md">
        <ModalOverlay />
        <ModalContent borderRadius="lg" overflow="hidden">
          <ModalHeader bg="red.50" color="red.700" fontWeight="bold" fontSize="md" py={4}>
            Cancellation Details
          </ModalHeader>
          <ModalCloseButton color="red.700" top="12px" />
          <ModalBody p={6}>
            <VStack align="stretch" spacing={5}>
              <Box>
                <Text fontSize="xs" color="gray.400" fontWeight="bold" textTransform="uppercase" letterSpacing="wider">
                  Reason
                </Text>
                <Text fontSize="sm" fontWeight="medium" color="gray.700" mt={1.5} whiteSpace="normal">
                  {cancelReason}
                </Text>
              </Box>

              <Box>
                <Text fontSize="xs" color="gray.400" fontWeight="bold" textTransform="uppercase" letterSpacing="wider" mb={2}>
                  Cancelled By
                </Text>
                <HStack spacing={3} bg="gray.50" p={3} borderRadius="md" borderWidth="1px" borderColor="gray.100">
                  <Avatar size="sm" src={avatarUrl} name={cancelledByName} />
                  <VStack align="flex-start" spacing={0.5}>
                    <Text fontSize="sm" fontWeight="semibold" color="gray.700">
                      {cancelledByName}
                    </Text>
                    <Text fontSize="xs" color="gray.400">
                      {cancelledByUser?.email || ""}
                    </Text>
                  </VStack>
                </HStack>
              </Box>

              <Box>
                <Text fontSize="xs" color="gray.400" fontWeight="bold" textTransform="uppercase" letterSpacing="wider">
                  Cancelled At
                </Text>
                <Text fontSize="sm" fontWeight="medium" color="gray.700" mt={1.5}>
                  {cancelledAtStr}
                </Text>
              </Box>
            </VStack>
          </ModalBody>
          <ModalFooter borderTopWidth="1px" borderColor="gray.100" py={3}>
            <Button onClick={() => setViewingRecord(null)} size="sm">
              Close
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    );
  }
}
