import { useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { wrapColumnsForReport } from "../reportHelpers";
import {
  Box,
  Button,
  Flex,
  FormControl,
  FormErrorMessage,
  Heading,
  HStack,
  InputGroup,
  InputRightElement,
  Tag,
} from "@chakra-ui/react";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { capitalizeStatus } from "../../../utils";

const serverUrl = import.meta.env.VITE_SERVER_URL;
export default function ArtWorkreport() {


  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const today = getToday();

  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("all");
  const [statusTab, setStatusTab] = useState("pending");

  const preFilters = {};
  if (statusTab === "deleted") {
    preFilters.status = 2;
  } else if (statusTab === "pending") {
    preFilters.status = 1;
    preFilters.artWorkStatus = { $nin: ["approval_pending", "Approval Pending", "approved", "Approved", "correction_required", "need_correction", "Correction Required", "rejected", "Rejected"] };
  } else if (statusTab === "approval_pending") {
    preFilters.status = 1;
    preFilters.artWorkStatus = { $in: ["approval_pending", "Approval Pending"] };
  } else if (statusTab === "approved") {
    preFilters.status = 1;
    preFilters.artWorkStatus = { $in: ["approved", "Approved"] };
  } else if (statusTab === "correction_required") {
    preFilters.status = 1;
    preFilters.artWorkStatus = { $in: ["correction_required", "need_correction", "Correction Required"] };
  } else if (statusTab === "rejected") {
    preFilters.status = 1;
    preFilters.artWorkStatus = { $in: ["rejected", "Rejected"] };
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
        `${serverUrl}/report-artwork/artwork?${queryParams.toString()}`,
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
      a.download = "ArtworkReport.xlsx";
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
        <title>Art Work | Parthoffset</title>
      </Helmet>

      {/* <PageHeader title="Permissions" subtitle="" pageTitle="Permissions" /> */}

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
          Sales Order Booking Report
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

      <Box flex="1" minH="0">
        <ListingLayout
        status={statusTab === "deleted" ? "deleted" : "all"}
        preFilters={preFilters}
        extraButtons={
          <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B" wrap="wrap">
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "pending" ? "white" : "transparent"}
              color={statusTab === "pending" ? "#DD6B20" : "gray.600"}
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
              bg={statusTab === "approval_pending" ? "white" : "transparent"}
              color={statusTab === "approval_pending" ? "#9857FF" : "gray.600"}
              boxShadow={statusTab === "approval_pending" ? "xs" : "none"}
              onClick={() => setStatusTab("approval_pending")}
              _hover={{ bg: statusTab === "approval_pending" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Approval Pending
            </Button>
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "approved" ? "white" : "transparent"}
              color={statusTab === "approved" ? "#1BC5BD" : "gray.600"}
              boxShadow={statusTab === "approved" ? "xs" : "none"}
              onClick={() => setStatusTab("approved")}
              _hover={{ bg: statusTab === "approved" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Approved
            </Button>
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "correction_required" ? "white" : "transparent"}
              color={statusTab === "correction_required" ? "#E53E3E" : "gray.600"}
              boxShadow={statusTab === "correction_required" ? "xs" : "none"}
              onClick={() => setStatusTab("correction_required")}
              _hover={{ bg: statusTab === "correction_required" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Correction Required
            </Button>
            <Button
              size="xs"
              variant="ghost"
              borderRadius="sm"
              bg={statusTab === "rejected" ? "white" : "transparent"}
              color={statusTab === "rejected" ? "#E53E3E" : "gray.600"}
              boxShadow={statusTab === "rejected" ? "xs" : "none"}
              onClick={() => setStatusTab("rejected")}
              _hover={{ bg: statusTab === "rejected" ? "white" : "gray.100" }}
              fontWeight="700"
              px={2.5}
              h="22px"
              fontSize="11px"
            >
              Rejected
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
          { name: "Art Work No", render: (row) => row.artWorkNumber || "-" },
          { name: "Sob No", value: "sobNo" },
          { name: "Date", value: "date", render: (row) => formatDate(row.date) },
          { name: "Client", value: ["client", "clientName"] },
          { name: "Product", value: ["product", "productName"] },
          { name: "Category", value: ["category", "name"] },
          { name: "Quantity", value: "totalQuantity" },
          {
            name: "Art Work Status",
            value: "artWorkStatus",
            render: (row) => {
              let content = capitalizeStatus(row.artWorkStatus) || "-";
              let bg = "#6c757d"; // default gray

              switch (row.artWorkStatus?.toLowerCase()) {
                case "approved":
                  bg = "#1BC5BD"; // green
                  break;
                case "pending":
                  bg = "#FFA800"; // yellow
                  break;
                case "approval_pending":
                  bg = "#9857FF"; // purple
                  break;
                case "correction_required":
                case "need_correction":
                case "rejected":
                  bg = "#E53E3E"; // red
                  break;
                case "done":
                case "complete":
                  bg = "#0073e9"; // blue
                  break;
                default:
                  bg = "#6c757d";
              }

              return (
                <Flex justify="flex-start" align="center" w="100%">
                  <Tag size="sm" variant="solid" bg={bg} color="white">
                    {content}
                  </Tag>
                </Flex>
              );
            },
          },
          { name: "Status", value: "status" },
        ])}
        url={`${serverUrl}/art-work?join=client,product,category,salesOrderBookingId`}
        actionsShow={false}
        updateurl={"/art-work/update"}
        createurl={"/art-work/create"}
        deleteurl={`${serverUrl}/art-work`}
        deleteMessage={
          "Deleting this art work will cause errors in the backend. Do you want to proceed ? "
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        status={statusTab === "deleted" ? "deleted" : "all"}
        showStatus={true}
        filters={filters}
        setFilters={setFilters}
        searchFields={["artWorkNumber", "artWorkNo", "sobNo", "client.clientName", "product.productName", "category.name", "salesOrderBookingId.artWorkNumber"]}
        moduleName="ArtWorkReport"
      />
      </Box>
    </Flex>
  );
}
