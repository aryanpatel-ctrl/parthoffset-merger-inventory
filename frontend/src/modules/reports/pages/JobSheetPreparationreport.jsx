import { useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { wrapColumnsForReport, useReportDownload } from "../reportHelpers";
import {
  Box,
  Button,
  FormControl,
  FormErrorMessage,
  Heading,
  HStack,
  InputGroup,
  InputRightElement,
  Flex,
  Text,
} from "@chakra-ui/react";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import CustomButton from "../../../shared/components/forms/CustomButton";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { datesOfFilters, rowsUrl, sheetReportRow } from "../../production/pages/listRows";

const sheetRowsUrl = rowsUrl("/job-sheet-preparation/rows");
/** The report's tabs as the rows' status (Deleted: cancelled) */
const SHEET_TAB_STATUS = { pending: "pending", completed: "complete", deleted: "cancelled" };

export default function JobSheetPreparationreport() {


  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  // The list's column header sort ("-orderNo,-updatedAt"): the download sends it, with the search, as the old team's
  const [listSort, setListSort] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const today = getToday();

  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("all");
  const [statusTab, setStatusTab] = useState("pending");

  // The rows asked (slim list rows, GET /job-sheet-preparation/rows): the tab's status and the days searched
  const preFilters = { status: SHEET_TAB_STATUS[statusTab] || "pending", ...datesOfFilters(filters) };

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

  const downloadReport = useReportDownload();
  const handleDownload = async () => {
    if (!validateDates()) return;
    try {
      const queryParams = new URLSearchParams();
      if (fromDate) queryParams.append("fromDate", fromDate);
      if (toDate) queryParams.append("toDate", toDate);
      if (statusTab) queryParams.append("status", statusTab);
      if (query && String(query).trim()) queryParams.append("search", String(query).trim());
      if (listSort) queryParams.append("sort", listSort);

      await downloadReport(`/report-jobsheet/job-sheet?${queryParams.toString()}`, "JobSheetPreparationReport.xlsx");
    } catch (error) {
      console.error("Download failed:", error);
    }
  };

  const fromDateRef = useRef(null);
  const toDateRef = useRef(null);

  return (
    <Flex direction="column" h="100%" minH="0">
      <Helmet>
        <title>Job Sheet Preparation Report | Parthoffset</title>
      </Helmet>


      {/* Header Filters */}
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
          Job Sheet Preparation Report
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

      {/* Listing Section */}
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
          {
            name: "Job Card No",
            width: "120px",
            minW: "120px",
            render: (row) => row.jobCardNo || "-"
          },
          {
            name: "Date",
            value: "createdAt",
            width: "105px",
            minW: "105px",
            render: (row) => formatDate(row.createdAt || row.updatedAt) || "-"
          },
          {
            // TEAM's report (2026-11-17): the sheet's products, each once
            name: "Product Name",
            minW: "220px",
            render: (row) => {
              const names = [...new Set((row.productNames || []).map((n) => String(n || "").trim()).filter((n) => n && n !== "-"))];
              if (!names.length) return "-";
              return (
                <Text whiteSpace="normal" wordBreak="break-word" lineHeight="1.4">
                  {names.join(", ")}
                </Text>
              );
            },
          },
          {
            name: "Art Work No",
            minW: "260px",
            render: (row) => {
              const details = row.artWorkDetails || [];
              const normId = (id) => String(id?._id || id || "");
              const populatedArtWorks = Array.isArray(row?.artWork) ? row.artWork : [];

              const artWorkNos = [
                ...new Set(
                  details
                    .map((d) => {
                      const matchedArt = populatedArtWorks.find(
                        (a) => normId(a?._id) === normId(d?.artWorkId)
                      );
                      return (
                        matchedArt?.artWorkNumber ||
                        matchedArt?.salesOrderBookingId?.artWorkNumber ||
                        d?.artWorkId?.artWorkNumber ||
                        d?.artWorkId?.salesOrderBookingId?.artWorkNumber ||
                        d?.artWorkNumber ||
                        matchedArt?.artWorkNo ||
                        d?.artWorkNo
                      );
                    })
                    .filter(Boolean)
                ),
              ];

              if (!artWorkNos.length && populatedArtWorks.length > 0) {
                populatedArtWorks.forEach((a) => {
                  const num =
                    a?.artWorkNumber ||
                    a?.salesOrderBookingId?.artWorkNumber ||
                    a?.artWorkNo;
                  if (num) artWorkNos.push(num);
                });
              }

              if (!artWorkNos.length) return "-";
              return (
                <Text
                  whiteSpace="normal"
                  wordBreak="break-word"
                  lineHeight="1.4"
                >
                  {artWorkNos.join(", ")}
                </Text>
              );
            },
          },
          {
            name: "Sob Id",
            minW: "260px",
            render: (row) => {
              const details = row.artWorkDetails || [];
              const sobNos = [...new Set(details.map((d) => d.sobNo).filter(Boolean))];
              if (!sobNos.length) return "-";
              return (
                <Text
                  whiteSpace="normal"
                  wordBreak="break-word"
                  lineHeight="1.4"
                >
                  {sobNos.join(", ")}
                </Text>
              );
            },
          },

          {
            name: "Artwork Status",
            width: "120px",
            minW: "115px",
            value: (row) => {
              const details =
                Array.isArray(row.artWork) && typeof row.artWork[0] === "object"
                  ? row.artWork
                  : row.artWorkDetails || [];
              const total = details.length || 0;
              const readyCount = details.filter(aw => {
                const isComplete = ["approved", "complete", "completed"].includes(String(aw.artWorkStatus || "").trim().toLowerCase());
                const isSent =
                  aw.sendForApproval?.status === "yes" ||
                  aw.sendForApprovalStatus === "yes" ||
                  aw.correctionInformation?.correctionRequire === "yes";
                const isFinal =
                  aw.correctionInformation?.markAsFinalRevision === true ||
                  aw.markAsFinalRevision === true ||
                  ["approved", "complete", "completed"].includes(String(aw.artWorkStatus || "").trim().toLowerCase());

                return isComplete && (isSent ? isFinal : true);
              }).length || 0;

              return `${readyCount}/${total}`;
            },
          },

          {
            name: "Job Sheet Status",
            width: "135px",
            minW: "130px",
            value: (row) => {
              const isComplete = ["complete", "completed", "done"].includes(
                String(row.jobSheetStatus || "").trim().toLowerCase()
              );
              const details =
                Array.isArray(row.artWork) && typeof row.artWork[0] === "object"
                  ? row.artWork
                  : row.artWorkDetails || [];
              const total = details.length || 0;
              const readyCount = details.filter(aw => {
                const isComplete = ["approved", "complete", "completed"].includes(String(aw.artWorkStatus || "").trim().toLowerCase());
                const isSent =
                  aw.sendForApproval?.status === "yes" ||
                  aw.sendForApprovalStatus === "yes" ||
                  aw.correctionInformation?.correctionRequire === "yes";
                const isFinal =
                  aw.correctionInformation?.markAsFinalRevision === true ||
                  aw.markAsFinalRevision === true ||
                  ["approved", "complete", "completed"].includes(String(aw.artWorkStatus || "").trim().toLowerCase());

                return isComplete && (isSent ? isFinal : true);
              }).length || 0;

              const isAllCompleted = readyCount === total && total > 0;

              return (
                <CustomButton
                  size="xs"
                  bg={isComplete ? "#1BC5BD" : "#EE9D01"}
                  color="white"
                  isDisabled={!isComplete && !isAllCompleted}
                  _hover={{
                    bg: isComplete ? "#18a99f" : "#d88b01",
                    boxShadow: "md",
                  }}
                >
                  {isComplete ? "Complete" : "Pending"}
                </CustomButton>
              );
            },
          },

          {
            name: "Job Card Flag",
            width: "130px",
            minW: "125px",
            value: (row) => {
              const isDone =
                row.jobCardFlag === true || ["true", "done", "completed"].includes(
                  String(row.jobCardFlag || "").trim().toLowerCase()
                );
              return (
                <CustomButton
                  size="xs"
                  bg={isDone ? "#1BC5BD" : "#EE9D01"}
                  color="white"
                  _hover={{
                    bg: isDone ? "#18a99f" : "#d88b01",
                    boxShadow: "md",
                  }}
                >
                  {isDone ? "Done" : "Pending"}
                </CustomButton>
              );
            },
          },
        ])}
        url="/job-sheet-preparation"
        listUrl={sheetRowsUrl}
        listRow={sheetReportRow}
        actionsShow={false}
        updateurl={"/job-sheet-preparation/update"}
        createurl={"/job-sheet-preparation/create"}
        deleteurl="/job-sheet-preparation"
        deleteMessage="Deleting this job sheet preparation will cause errors in the backend. Do you want to proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        onSortChange={setListSort}
        setQuery={setQuery}
        status={statusTab === "deleted" ? "deleted" : "all"}
        showStatus={true}
        filters={filters}
        setFilters={setFilters}
        searchFields={["jobCardNo", "artWorkDetails.sobNo", "artWorkDetails.productName", "artWorkDetails.artWorkNo", "artWorkDetails.artWorkNumber", "jobSheetStatus", "createdAt"]}
        moduleName="JobSheetPreparationReport"
      />
      </Box>
    </Flex>
  );
}
