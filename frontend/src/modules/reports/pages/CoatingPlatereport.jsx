import { useEffect, useState, useRef } from "react";
import { useUser } from "../../../Admin/context/UserContext";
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
  Tooltip,
  Text,
  InputGroup,
  InputRightElement,
  Flex,
} from "@chakra-ui/react";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { useMultipleDropdowns } from "../../../hooks/useDropdownData";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

const serverUrl = import.meta.env.VITE_SERVER_URL;

const getTotalCoatingPlateCount = (row) => {
  const hasSavedPlateCount =
    row.noOfPlate !== undefined && row.noOfPlate !== null && row.noOfPlate !== "";
  const basePlateCount = hasSavedPlateCount ? Number(row.noOfPlate) || 0 : 1;
  return basePlateCount + (Number(row.noOfExtraPlates) || 0);
};

const formatColorValue = (value) => {
  if (!value) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^[a-f\d]{24}$/i.test(trimmed)) return "";
    return trimmed.toUpperCase();
  }
  if (typeof value === "object") {
    const label =
      value.colorCode ||
      value.code ||
      value.name ||
      value.materialName ||
      value.inkName ||
      value.label ||
      "";
    return typeof label === "string" ? label.trim().toUpperCase() : "";
  }
  return String(value).trim().toUpperCase();
};

const getCoatingPlateColor = (row) => {
  return formatColorValue(row.colorCode) || "K";
};

export default function CoatingPlatereport() {
  const { permission } = useUser();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const today = getToday();

  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("all");
  const [statusTab, setStatusTab] = useState("active");

  const preFilters = statusTab === "deleted" ? { status: 2 } : {};

  const { data: dropdowns } = useMultipleDropdowns({
    machines: { endpoint: "/machine", params: { limit: 500 } },
  });
  const { machines = [] } = dropdowns;

  // ✅ Re-apply filters on mount if they exist in sessionStorage
  useEffect(() => {
    if (fromDate || toDate || query) {
      handleSearch();
    }
  }, []);

  // ✅ Apply Date Filter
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

  // ✅ Apply Date Filter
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
        `${serverUrl}/report-coating-plate/coating-plate?${queryParams.toString()}`,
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
      a.download = "CoatingPlateReport.xlsx";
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
        <title>Coating Plate Report | Parthoffset</title>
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
          Coating Plate Report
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
          <Button
            size="xs"
            variant={statusTab === "deleted" ? "solid" : "ghost"}
            bg={statusTab === "deleted" ? "#E53E3E" : "gray.50"}
            color={statusTab === "deleted" ? "white" : "gray.600"}
            border="1px solid"
            borderColor={statusTab === "deleted" ? "#E53E3E" : "#4C585B"}
            onClick={() => setStatusTab(statusTab === "deleted" ? "active" : "deleted")}
            _hover={{ bg: statusTab === "deleted" ? "#C53030" : "gray.100" }}
            fontWeight="700"
            px={3}
            h="22px"
            fontSize="11px"
          >
            Deleted
          </Button>
        }
        columns={wrapColumnsForReport([
          { name: "Job Card No", render: (row) => row.jobCardNo?.jobCardNo || "-" },
          {
            name: "Coating Plate Created Date",
            value: "createdAt",
            render: (row) => formatDate(row.createdAt || row.updatedAt) || "-"
          },
          {
            name: "Plate Size",
            render: (row) => {
              // Owner 2026-11-21: its machine by id (an older record by its name)
              const machineName = row.coatingPlateMachine;
              const machine = machines.find(m => row.coatingPlateMachineId && m._id === row.coatingPlateMachineId) || machines.find(m => m.machineName === machineName || m.machineIdentifier === machineName);
              if (!machine) return "-";
              const len = machine.plateSizeLength || "";
              const wid = machine.plateSizeWidth || "";
              if (len && wid) return `${len} x ${wid}`;
              return len || wid || "-";
            }
          },
          { name: "Extra Plate Qty", value: "noOfExtraPlates" },
          {
            name: "Total Plate Count",
            value: getTotalCoatingPlateCount,
          },
          {
            name: "Color",
            value: getCoatingPlateColor,
          },
          {
            name: "Extra Plate Reason",
            render: (row) => {
              let reason = row.extraPlateReason || "";
              if (reason.includes("Other") && row.otherReason) {
                reason = reason.replace("Other", `Other (${row.otherReason})`);
              }
              if (!reason) return "-";

              const reasons = reason.split(",").map((r) => r.trim()).filter(Boolean);
              if (reasons.length > 1) {
                return (
                  <Tooltip label={reason} hasArrow placement="top">
                    <Text cursor="pointer" fontSize="11px">
                      {reasons[0]}...
                    </Text>
                  </Tooltip>
                );
              }
              return <Text fontSize="11px">{reason}</Text>;
            },
          },
          { name: "Status", value: "status" },
        ])}
        // Do not pass `join=` here; CoatingPlateService already populates jobCardNo + coating names.
        url={`${serverUrl}/coating-plate`}
        actionsShow={false}
        updateurl={"/coating-plate/update"}
        createurl={"/coating-plate/create"}
        deleteurl={`${serverUrl}/coating-plate`}
        deleteMessage="Deleting this coating plate record may affect related records. Proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        status={statusTab === "deleted" ? "deleted" : "all"}
        showStatus={true}
        filters={filters}
        setFilters={setFilters}
        searchFields={["jobCardNo.jobCardNo", "jobCardNo.artWorkDetails.sobNo", "createdAt"]}
        moduleName="CoatingPlateReport"
        updatePermission={permission?.includes("coatingPlate_update")}
        deletePermission={permission?.includes("coatingPlate_delete")}
      />
      </Box>
    </Flex>
  );
}
