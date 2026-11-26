import { useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import JobStatusFilter, { useJobStatus } from "../../process_approval/components/JobStatusFilter";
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
  Text,
  Flex,
} from "@chakra-ui/react";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { resolveJobCardPaperTypes } from "../../process_approval/components/JobCardPrintView";

const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function JobCardSchedullingreport() {
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const today = getToday();

  const [errors, setErrors] = useState({});
  const statusFilter = useJobStatus();
  const preFilters = statusFilter.preFilters;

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
        columnName: "createdAt",
        searchType: "between",
        searchValue: `${fromDate},${toDate}`,
      });
    } else if (fromDate) {
      newFilters.push({
        columnName: "createdAt",
        searchType: "gte",
        searchValue: fromDate,
      });
    } else if (toDate) {
      newFilters.push({
        columnName: "createdAt",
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
      // The file holds what the list shows: All leaves cancelled cards out, as the list does
      queryParams.append("status", statusFilter.tab === "all" ? "open,not_started,in_process,stopped,complete" : statusFilter.tab);

      const token = localStorage.getItem("admin_accessToken");
      if (!token) {
        alert("You are not logged in. Please log in again.");
        return;
      }

      const response = await fetch(
        `${serverUrl}/report-jobcard/job-card?${queryParams.toString()}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${token}`,
          },
        }
      );

      if (!response.ok) throw new Error("Failed to download report");

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "JobCardSchedulingReport.xlsx";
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
        <title>Job Card Scheduling Report | Parthoffset</title>
      </Helmet>

      {/* Filter Header Panel */}
      <Box
        bg="white"
        p={3}
        borderRadius="lg"
        shadow="sm"
        mb={2}
        borderWidth="1px"
        borderColor="gray.200"
        flexShrink={0}
        position="sticky"
        top={0}
        zIndex={5}
      >
        <HStack spacing={4} align="flex-end" flexWrap="wrap">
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
        status={statusFilter.listStatus}
        preFilters={preFilters}
        extraButtons={<JobStatusFilter filter={statusFilter} />}
        columns={wrapColumnsForReport([
          { name: "Job Card No", value: ["jobCardNo", "jobCardNo"] },
          { name: "Created Date", value: "createdAt", render: (row) => formatDate(row.createdAt) },
          {
            name: "Sob No",
            render: (row) => {
              const details = row.artWorkDetails || [];
              const sobNos = [...new Set(details.map((d) => d.sobNo).filter(Boolean))];
              return sobNos.length > 0 ? sobNos.join(', ') : '-';
            }
          },
          {
            name: "Reference ID",
            render: (row) => {
              if (row.jobCardNo?.artWork && row.jobCardNo.artWork.length > 0) {
                for (const art of row.jobCardNo.artWork) {
                  if (art?.salesOrderBookingId?.referenceId) {
                    return art.salesOrderBookingId.referenceId;
                  }
                }
              }
              return "-";
            }
          },
          { name: "Category", value: ["category", "name"] },
          {
            name: "Paper Type",
            value: (row) => resolveJobCardPaperTypes(row),
            render: (row) => resolveJobCardPaperTypes(row),
          },
          { name: "GSM", value: "gsm" },
          {
            name: "Job Card Status",
            value: "jobCardStatus",
            render: (row) => {
              const s = String(row.jobCardStatus || "open").toLowerCase();
              const color = s === "completed" ? "#1BC5BD" : s === "cancelled" ? "#F64E60" : "#FFA800";
              return <span style={{ color, fontSize: "12px", fontWeight: 500, textTransform: "capitalize" }}>{s.replace(/_/g, " ")}</span>;
            }
          },
        ])}
        url={`${serverUrl}/job-card-generate?join=jobCardNo,category,paperType`}
        actionsShow={false}
        updateurl={"/manufacturing/production-planning/edit"}
        createurl={"/job-card-generate/create"}
        deleteurl={`${serverUrl}/job-card-generate`}
        deleteMessage="Deleting this job card record may affect related records. Proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        searchFields={["jobCardNo.jobCardNo", "artWorkDetails.sobNo", "category.name", "paperType.name"]}
        moduleName="JobCardSchedulingReport"
      />
      </Box>
    </Flex>
  );
}
