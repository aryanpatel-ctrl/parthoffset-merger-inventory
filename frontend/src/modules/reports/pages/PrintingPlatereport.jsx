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
import ExtraPlateQtyCell from "../../process_approval/components/ExtraPlateQtyCell";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

const serverUrl = import.meta.env.VITE_SERVER_URL;

// Count plates for a side: CMYK toggles that are true + number of pantone inks
// (only when the pantone toggle is on). Mirrors the form's logic so the report
// stays correct even if the saved noOfFront/Back/Extra fields are 0.
const countPlatesForSide = (side) => {
  if (!side || !side.colors) return 0;
  const { colors, pantoneInkCodes } = side;
  const cmykCount = ["c", "m", "y", "k"].filter((key) => colors?.[key]).length;
  const pantoneCount = colors?.pantone ? (pantoneInkCodes?.length || 0) : 0;
  return cmykCount + pantoneCount;
};

// Final fallback: derive plate counts from the linked jobCard's artworks
// by aggregating CMYK + pantone inks across every artwork row.
const countPlatesFromJobCardArtworks = (jobCard) => {
  const artworks = jobCard?.artWorkDetails;
  if (!Array.isArray(artworks) || artworks.length === 0) return 0;

  const aggregated = {
    front: { c: false, m: false, y: false, k: false, pantone: false, inks: new Set() },
    back: { c: false, m: false, y: false, k: false, pantone: false, inks: new Set() },
  };

  const inkId = (ink) => (ink && typeof ink === "object" ? ink._id || ink.id : ink);

  artworks.forEach((aw) => {
    const sides = [
      { src: aw?.printingFrontSide, target: aggregated.front, fallbackInks: aw?.frontPantoneInkCode },
      { src: aw?.printingBackSide, target: aggregated.back, fallbackInks: aw?.backPantoneInkCode },
    ];

    sides.forEach(({ src, target, fallbackInks }) => {
      const colors = src?.colors || {};
      if (colors.c) target.c = true;
      if (colors.m) target.m = true;
      if (colors.y) target.y = true;
      if (colors.k) target.k = true;
      if (colors.pantone) target.pantone = true;

      const inkList =
        Array.isArray(src?.pantoneInkCodes) && src.pantoneInkCodes.length
          ? src.pantoneInkCodes
          : (Array.isArray(fallbackInks) ? fallbackInks : []);

      inkList.forEach((ink) => {
        const id = inkId(ink);
        if (id) target.inks.add(String(id));
      });
    });
  });

  const tally = (s) =>
    ["c", "m", "y", "k"].filter((key) => s[key]).length + (s.pantone ? s.inks.size : 0);

  return tally(aggregated.front) + tally(aggregated.back);
};

const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

const isObjectIdLike = (value) =>
  typeof value === "string" && OBJECT_ID_PATTERN.test(value.trim());

const getInkName = (ink) => {
  if (!ink) return "";
  if (typeof ink === "string") return isObjectIdLike(ink) ? "" : ink;
  if (typeof ink === "object") {
    return (
      ink.materialName ||
      ink.name ||
      ink.inkName ||
      ink.PANTONENAME ||
      ink.pantoneName ||
      ink.label ||
      ""
    );
  }
  return "";
};

const getInkNames = (inks = []) => {
  if (!Array.isArray(inks)) return [];
  return inks.map(getInkName).filter(Boolean);
};

const getColorsFromSide = (side, fallbackInks = []) => {
  if (!side || !side.colors) return [];
  const colors = [];
  if (side.colors.c) colors.push("C");
  if (side.colors.m) colors.push("M");
  if (side.colors.y) colors.push("Y");
  if (side.colors.k) colors.push("K");

  if (side.colors.pantone) {
    const ownInkNames = getInkNames(side.pantoneInkCodes);
    const fallbackInkNames = getInkNames(fallbackInks);
    const pantoneNames = ownInkNames.length ? ownInkNames : fallbackInkNames;
    pantoneNames.forEach((name) => colors.push(name));
  }

  return colors;
};

const getFrontColorsFromJobCardArtworks = (jobCard) => {
  const artworks = jobCard?.artWorkDetails;
  if (!Array.isArray(artworks) || artworks.length === 0) return [];

  const all = new Set();
  artworks.forEach((aw) => {
    getColorsFromSide(aw?.printingFrontSide, aw?.frontPantoneInkCode).forEach((c) => all.add(c));
  });
  return Array.from(all);
};

const getBackColorsFromJobCardArtworks = (jobCard) => {
  const artworks = jobCard?.artWorkDetails;
  if (!Array.isArray(artworks) || artworks.length === 0) return [];

  const all = new Set();
  artworks.forEach((aw) => {
    getColorsFromSide(aw?.printingBackSide, aw?.backPantoneInkCode).forEach((c) => all.add(c));
  });
  return Array.from(all);
};

const getPrintingPlateFrontColors = (row) => {
  const allColors = new Set([
    ...getColorsFromSide(row.printingFrontSide),
    ...getColorsFromSide(row.extraFrontSide),
  ]);

  getFrontColorsFromJobCardArtworks(row.jobCardNo).forEach((color) => allColors.add(color));

  return Array.from(allColors).join(", ") || "-";
};

const getPrintingPlateBackColors = (row) => {
  const allColors = new Set([
    ...getColorsFromSide(row.printingBackSide),
    ...getColorsFromSide(row.extraBackSide),
  ]);

  getBackColorsFromJobCardArtworks(row.jobCardNo).forEach((color) => allColors.add(color));

  return Array.from(allColors).join(", ") || "-";
};

export default function PrintingPlatereport() {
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

  // ✅ Apply Date Filters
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
        `${serverUrl}/report-printing-plate/printing-plate?${queryParams.toString()}`,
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
      a.download = "PrintingPlateReport.xlsx";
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
        <title>Printing Plate Report | Parthoffset</title>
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
          Printing Plate Report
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

      {/* Listing Table */}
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
            name: "Printing Plate Created Date",
            value: "createdAt",
            render: (row) => formatDate(row.createdAt || row.updatedAt) || "-"
          },
          {
            name: "Plate Size",
            render: (row) => {
              // Owner 2026-11-21: its machine by id (an older record by its name)
              const machineName = row.printingPlateMachine;
              const machine = machines.find(m => row.printingPlateMachineId && m._id === row.printingPlateMachineId) || machines.find(m => m.machineName === machineName || m.machineIdentifier === machineName);
              if (!machine) return "-";
              const len = machine.plateSizeLength || "";
              const wid = machine.plateSizeWidth || "";
              if (len && wid) return `${len} x ${wid}`;
              return len || wid || "-";
            }
          },
          {
            name: "Extra Plate Qty",
            value: "noOfExtraPlates",
            render: (row) => <ExtraPlateQtyCell row={row} />,
          },
          {
            name: "Total Plate Count",
            // Three-tier fallback: saved counts → row's own colors → aggregated
            // colors from the linked jobCard's artworks.
            value: (row) => {
              const savedFront = Number(row.noOfFrontPlate) || 0;
              const savedBack = Number(row.noOfBackPlate) || 0;
              const savedExtra = Number(row.noOfExtraPlates) || 0;
              const savedTotal = savedFront + savedBack + savedExtra;
              if (savedTotal > 0) return savedTotal;

              const fromOwnSides =
                countPlatesForSide(row.printingFrontSide) +
                countPlatesForSide(row.printingBackSide) +
                countPlatesForSide(row.extraFrontSide) +
                countPlatesForSide(row.extraBackSide);
              if (fromOwnSides > 0) return fromOwnSides + savedExtra;

              return countPlatesFromJobCardArtworks(row.jobCardNo) + savedExtra;
            },
          },
          {
            name: "Front Colors",
            value: getPrintingPlateFrontColors,
          },
          {
            name: "Back Colors",
            value: getPrintingPlateBackColors,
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
        // NOTE: Do not pass `join=` here. BaseService's `join` populates with a default
        // `select` intended for User fields (name/userName/email) which breaks Ink
        // lookups (materialName). PrintingPlateService already populates these paths.
        url={`${serverUrl}/printing-plate`}
        actionsShow={false}
        updateurl={"/printing-plate/update"}
        createurl={"/printing-plate/create"}
        deleteurl={`${serverUrl}/printing-plate`}
        deleteMessage="Deleting this printing plate record may affect related records. Proceed?"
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
        moduleName="PrintingPlateReport"
        updatePermission={permission?.includes("printingPlate_update")}
        deletePermission={permission?.includes("printingPlate_delete")}
      />
      </Box>
    </Flex>
  );
}
