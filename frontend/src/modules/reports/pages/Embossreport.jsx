import { useEffect, useState, useRef } from "react";
import { Helmet } from "react-helmet";
import { useUser } from "../../../Admin/context/UserContext";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { useTheme } from "../../../Admin/context/ThemeContext";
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
} from "@chakra-ui/react";
import { CalendarIcon } from "@chakra-ui/icons";
import InputMask from "react-input-mask";
import CustomFormLabel from "../../../shared/components/forms/CustomFormLabel";
import CustomInput from "../../../shared/components/forms/CustomInput";
import { toDisplayDate, toStateDate, getToday } from "../../../utils/dateUtils";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";

const serverUrl = import.meta.env.VITE_SERVER_URL;

const StatusTabs = ({ activeTab, onTabChange }) => {
  const tabs = [
    { label: "Pending", value: "pending" },
    { label: "Draft", value: "draft" },
    { label: "Sent", value: "complete" },
    { label: "Deleted", value: "deleted" },
  ];

  return (
    <Flex
      border="1px solid"
      borderColor="#E2E8F0"
      borderRadius="full"
      p="3px"
      bg="white"
      align="center"
      h="34px"
      w={{ base: "100%", md: "auto" }}
    >
      {tabs.map((tab) => {
        const isActive = activeTab === tab.value;
        const activeBg =
          tab.value === "complete"
            ? "linear-gradient(135deg, #1BC5BD 0%, #0BB783 100%)"
            : tab.value === "draft"
            ? "linear-gradient(135deg, #7F56D9 0%, #9E77ED 100%)"
            : tab.value === "deleted"
            ? "linear-gradient(135deg, #E53E3E 0%, #C53030 100%)"
            : "linear-gradient(135deg, #275B9B 0%, #38B2AC 100%)";

        return (
          <Box
            key={tab.value}
            onClick={() => onTabChange(tab.value)}
            px={{ base: 3, md: 5 }}
            h="100%"
            borderRadius="full"
            display="flex"
            alignItems="center"
            justifyContent="center"
            fontSize="xs"
            fontWeight="600"
            cursor="pointer"
            transition="all 0.2s ease"
            bg={isActive ? activeBg : "transparent"}
            color={isActive ? "white" : "#4A5568"}
            _hover={!isActive ? { color: "#2D3748", bg: "#F7FAFC" } : {}}
            textAlign="center"
          >
            {tab.label}
          </Box>
        );
      })}
    </Flex>
  );
};

export default function Embossreport() {
  const { permission } = useUser();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const today = getToday();
  const { getStyles } = useTheme();
  const [errors, setErrors] = useState({});
  const [status, setStatus] = useState("all");
  const [statusTab, setStatusTab] = useState("pending");

  const isObjectIdStr = (val) => typeof val === "string" && /^[a-f\d]{24}$/i.test(val.trim());

  const getCleanJcNo = (val) => {
    if (!val) return null;
    if (typeof val === "string") {
      const trimmed = val.trim();
      if (trimmed !== "" && !isObjectIdStr(trimmed)) return trimmed;
      return null;
    }
    if (typeof val === "object" && val !== null) {
      if (val.jobCardNo) {
        const cleaned = getCleanJcNo(val.jobCardNo);
        if (cleaned) return cleaned;
      }
      if (val.pendingJobCardNo && typeof val.pendingJobCardNo === "string" && !isObjectIdStr(val.pendingJobCardNo)) {
        return val.pendingJobCardNo;
      }
      if (val.jobCardNumber && typeof val.jobCardNumber === "string" && !isObjectIdStr(val.jobCardNumber)) {
        return val.jobCardNumber;
      }
      if (Array.isArray(val.artWorkDetails) && val.artWorkDetails.length > 0) {
        for (const d of val.artWorkDetails) {
          const cleaned = getCleanJcNo(d?.jobCardNo);
          if (cleaned) return cleaned;
        }
      }
      if (Array.isArray(val.artWork) && val.artWork.length > 0) {
        for (const aw of val.artWork) {
          const cleaned = getCleanJcNo(aw?.jobCardNo);
          if (cleaned) return cleaned;
        }
      }
    }
    return null;
  };

  const getDraftItems = (row, activeTabVal) => {
    const isPending = activeTabVal === "pending" || (row.embossStatus || "").toLowerCase() === "pending";
    if (isPending) return null;

    const items = Array.isArray(row.selectedEmbossIds) && row.selectedEmbossIds.length > 0
      ? row.selectedEmbossIds
      : [];

    if (items.length > 0) {
      const sharedJcObj = items.find((i) => i && typeof i.jobCardNo === "object" && i.jobCardNo !== null && i.jobCardNo.jobCardNo)?.jobCardNo ||
        (typeof row.jobCardNo === "object" && row.jobCardNo !== null ? row.jobCardNo : null);

      const sharedJcNo = getCleanJcNo(sharedJcObj) || getCleanJcNo(row.jobCardNo) ||
        (Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0 ? getCleanJcNo(row.jobCardNos[0]) : null);

      const sharedProdName = items.find((i) =>
        i && typeof i === "object" && (
          i.productName ||
          i.productId?.productName ||
          i.artWorkId?.product?.productName ||
          i.artWorkId?.productId?.productName
        )
      )?.artWorkId?.product?.productName ||
      items.find((i) => i?.productId?.productName)?.productId?.productName ||
      sharedJcObj?.artWorkDetails?.[0]?.productName ||
      sharedJcObj?.artWorkDetails?.[0]?.productId?.productName ||
      (typeof row.productId === "object" ? row.productId?.productName : null);

      const list = [];
      items.forEach((item, idx) => {
        if (!item) return;
        const itemObj = (typeof item === "object" && item !== null) ? item : {};
        const jcObj = (typeof itemObj.jobCardNo === "object" && itemObj.jobCardNo !== null)
          ? itemObj.jobCardNo
          : ((typeof row.jobCardNo === "object" && row.jobCardNo !== null) ? row.jobCardNo : (sharedJcObj || {}));

        const pluralJc = (Array.isArray(itemObj.jobCardNos) && itemObj.jobCardNos.length > 0 ? itemObj.jobCardNos : (Array.isArray(row.jobCardNos) && row.jobCardNos.length > 0 ? row.jobCardNos : []));
        const pluralJcStr = pluralJc.map(j => getCleanJcNo(j)).filter(Boolean).join(", ");

        const jcName = getCleanJcNo(itemObj.jobCardNo) ||
          getCleanJcNo(jcObj) ||
          getCleanJcNo(row.jobCardNo) ||
          (pluralJcStr || null) ||
          sharedJcNo ||
          "-";

        const art = (typeof itemObj.artWorkId === "object" && itemObj.artWorkId !== null) ? itemObj.artWorkId : ((typeof row.artWorkId === "object" && row.artWorkId !== null) ? row.artWorkId : null);
        const prod = (typeof itemObj.productId === "object" && itemObj.productId !== null) ? itemObj.productId : ((typeof row.productId === "object" && row.productId !== null) ? row.productId : null);

        let sobNo = art?.sobNo || art?.salesOrderBookingId?.sobNo || itemObj?.sobNo || itemObj?.artWorkId?.sobNo || itemObj?.artWorkId?.salesOrderBookingId?.sobNo || row.artWorkId?.sobNo || row.artWorkId?.salesOrderBookingId?.sobNo;
        if ((!sobNo || sobNo === "-") && jcObj.artWorkDetails) {
          const matchedDetail = jcObj.artWorkDetails.find((d) =>
            d && (
              (prod && String(d.productId?._id || d.productId || "") === String(prod._id || prod)) ||
              (art && String(d.artWorkId?._id || d.artWorkId || "") === String(art._id || art))
            )
          ) || jcObj.artWorkDetails[idx] || jcObj.artWorkDetails[0];
          sobNo = matchedDetail?.sobNo || matchedDetail?.salesOrderBookingId?.sobNo;
        }
        if (!sobNo) sobNo = jcObj.sobNo || jcObj.salesOrderBookingId?.sobNo || "-";

        let prodName =
          prod?.productName ||
          itemObj.productName ||
          itemObj.productId?.productName ||
          art?.productName ||
          art?.product?.productName ||
          art?.productId?.productName ||
          itemObj.artWorkId?.productName ||
          itemObj.artWorkId?.product?.productName ||
          itemObj.artWorkId?.productId?.productName ||
          sharedProdName ||
          (typeof row.productId === "object" ? row.productId?.productName : null) ||
          row.productName ||
          row.artWorkId?.productName ||
          row.artWorkId?.product?.productName ||
          row.artWorkId?.productId?.productName;

        if ((!prodName || prodName === "-") && jcObj.artWorkDetails) {
          const matchedDetail = jcObj.artWorkDetails.find((d) =>
            d && (
              (prod && String(d.productId?._id || d.productId || "") === String(prod._id || prod)) ||
              (art && String(d.artWorkId?._id || d.artWorkId || "") === String(art._id || art)) ||
              (sobNo && String(d.sobNo || d.salesOrderBookingId?.sobNo || "") === String(sobNo))
            )
          ) || jcObj.artWorkDetails[idx] || jcObj.artWorkDetails[0];
          prodName = matchedDetail?.productName || matchedDetail?.productId?.productName || matchedDetail?.product?.productName;
        }
        if (!prodName) prodName = sharedProdName || "-";

        let itemUps = itemObj.upsEmboss || itemObj.ups || (idx === 0 ? (row.upsEmboss || row.ups) : null);
        if (!itemUps || itemUps === "-") itemUps = "";

        let itemRef = itemObj.reference || itemObj.referenceId || (idx === 0 ? (row.reference || row.referenceId || "") : "");

        let embType = "-";
        if (itemObj.embossType) {
          if (Array.isArray(itemObj.embossType)) {
            embType = itemObj.embossType.join(", ") || "-";
          } else if (typeof itemObj.embossType === "string") {
            embType = itemObj.embossType;
          }
        } else if (row.embossType) {
          if (Array.isArray(row.embossType)) {
            embType = row.embossType.join(", ") || "-";
          } else if (typeof row.embossType === "string") {
            embType = row.embossType;
          }
        }

        list.push({
          jobCardNo: jcName || "-",
          sobNo: sobNo || "-",
          productName: prodName || "-",
          embossType: embType || "-",
          ups: itemUps || "-",
          reference: itemRef,
        });
      });

      if (list.length > 0) return list;
    }

    return null;
  };

  const preFilters =
    statusTab === "deleted"
      ? { status: { $ne: 1 } }
      : statusTab === "pending"
      ? { $or: [{ embossStatus: "pending" }, { embossStatus: null }, { embossStatus: "" }, { embossStatus: { $exists: false } }], status: 1 }
      : statusTab === "draft"
      ? { embossStatus: { $in: ["draft", "draft_child"] }, status: 1, $or: [{ selectedEmbossIds: { $exists: true, $not: { $size: 0 } } }, { embossStatus: "draft" }] }
      : { embossStatus: { $in: ["complete", "complete_child"] }, status: 1, $or: [{ selectedEmbossIds: { $exists: true, $not: { $size: 0 } } }, { embossStatus: "complete" }] };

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
        `${serverUrl}/report-emboss/emboss?${queryParams.toString()}`,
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
      a.download = "EmbossReport.xlsx";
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
        <title>Emboss Report | Parthoffset</title>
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
          Emboss Report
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
          <StatusTabs
            activeTab={statusTab}
            onTabChange={(tab) => {
              setStatusTab(tab);
              setSelectedRows([]);
            }}
          />
        }
        columns={wrapColumnsForReport([
          {
            name: "Job Card No",
            render: (row) => {
              const draftItems = getDraftItems(row, statusTab);
              if (draftItems && draftItems.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItems.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", fontWeight: 600, minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {item.jobCardNo}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItems && draftItems.length === 1) {
                return draftItems[0].jobCardNo;
              }
              return getCleanJcNo(row.jobCardNo) || row.pendingJobCardNo || "-";
            }
          },
          {
            name: "SOB ID",
            render: (row) => {
              const draftItems = getDraftItems(row, statusTab);
              if (draftItems && draftItems.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItems.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {item.sobNo}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItems && draftItems.length === 1) {
                return draftItems[0].sobNo;
              }
              return row.artWorkId?.sobNo || row.artWorkId?.salesOrderBookingId?.sobNo || row.sobNo || "-";
            }
          },
          {
            name: "Reference ID",
            render: (row) => {
              const draftItems = getDraftItems(row, statusTab);
              if (draftItems && draftItems.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItems.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {item.reference || "-"}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItems && draftItems.length === 1 && draftItems[0].reference) {
                return draftItems[0].reference;
              }
              return row.reference || row.artWorkId?.salesOrderBookingId?.referenceId || "-";
            }
          },
          { name: "PO No", render: (row) => row.artWorkId?.poNo || row.poNo || "-" },
          { name: "Date", value: "date", render: (row) => formatDate(row.date) },
          {
            name: "Product",
            render: (row) => {
              const draftItems = getDraftItems(row, statusTab);
              if (draftItems && draftItems.length > 1) {
                return (
                  <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                    {draftItems.map((item, idx) => (
                      <span key={idx} style={{ whiteSpace: "nowrap", minHeight: "22px", display: "flex", alignItems: "center" }}>
                        {item.productName}
                      </span>
                    ))}
                  </div>
                );
              }
              if (draftItems && draftItems.length === 1) {
                return draftItems[0].productName;
              }
              return row.productName || row.productId?.productName || row.artWorkId?.productName || "-";
            }
          },
          {
            name: "Emboss Status",
            value: "embossStatus",
            render: (row) => {
              let color = "";
              const s = (row.embossStatus || "pending").toLowerCase();
              switch (s) {
                case "pending": color = "#FFA800"; break;
                case "draft": case "draft_child": color = "#7F56D9"; break;
                case "complete": case "complete_child": color = "#1BC5BD"; break;
                default: color = "#6c757d";
              }
              const label = (s === "complete" || s === "complete_child") ? "Sent" : (s.startsWith("draft") ? "Draft" : "Pending");
              return <span style={{ color, fontSize: "11px", fontWeight: 500 }}>{label}</span>;
            },
          },
          { name: "Status", value: "status" },
        ])}
        url={`${serverUrl}/emboss?join=productId,artWorkId,jobCardNo,jobCardNos,selectedEmbossIds&populate=${encodeURIComponent(JSON.stringify([{"path":"artWorkId","populate":[{"path":"salesOrderBookingId"}]},{"path":"jobCardNo","populate":[{"path":"artWork","populate":[{"path":"salesOrderBookingId"}]}]},{"path":"selectedEmbossIds","populate":[{"path":"productId"},{"path":"artWorkId","populate":[{"path":"salesOrderBookingId"}]},{"path":"jobCardNo"}]}]))}`}
        actionsShow={false}
        updateurl={"/emboss/update"}
        createurl={"/emboss/create"}
        deleteurl={`${serverUrl}/emboss`}
        deleteMessage="Deleting this emboss record may affect related records. Proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        status={statusTab === "deleted" ? "deleted" : "all"}
        showStatus={true}
        filters={filters}
        setFilters={setFilters}
        searchFields={["jobCardNo.jobCardNo", "artWorkId.artWorkNumber", "artWorkId.artWorkNo", "artWorkId.sobNo", "artWorkId.poNo", "productId.productName", "artWorkId.salesOrderBookingId.sobNo", "artWorkId.salesOrderBookingId.referenceId", "jobCardNo.artWork.salesOrderBookingId.referenceId"]}
        moduleName="EmbossReport"
        updatePermission={permission?.includes("emboss_update")}
        deletePermission={permission?.includes("emboss_delete")}
      />
      </Box>
    </Flex>
  );
}
