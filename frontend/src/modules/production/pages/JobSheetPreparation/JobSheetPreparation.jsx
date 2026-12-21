import { useState, useEffect } from "react";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import CustomButton from "../../../../shared/components/forms/CustomButton";
import { jobSheetService } from "../../../../api/services";
import {
  Modal,
  ModalOverlay,
  ModalContent,
  ModalHeader,
  ModalBody,
  ModalFooter,
  Box,
  Text,
  Table,
  Thead,
  Tbody,
  Tr,
  Th,
  Td,
  Select,
  HStack,
  Button,
  Tooltip,
} from "@chakra-ui/react";
import { useNavigate } from "react-router-dom";
import { Helmet } from "react-helmet";
import JobSheetPreparationUpdateForm from "./JobSheetPreparationUpdateForm";
import { useCustomToast } from "../../../../hooks/useCustomToast";
import apiClient from "../../../../api/client";
import { ReasonDialog } from "../../../../shared/doc";
import { rowsUrl, sheetRow } from "../listRows";

// The server's refusal of Complete when a printed side has no PDF read (the form asks the same reason)
const NO_PDF_REFUSAL = /can't be completed: the (front|back) has no PDF read/;

const formatPendingExceedQty = (orderQty, productionQty) => {
  const difference = Number(productionQty || 0) - Number(orderQty || 0);
  if (difference > 0) return { value: difference, display: `+${difference}`, color: "green.600" }; // Exceeded
  if (difference < 0) return { value: difference, display: `${difference}`, color: "orange.500" }; // Still pending
  return { value: 0, display: "0", color: "gray.600" }; // Exact
};



const displayVal = (val) => {
  if (val === undefined || val === null || val === "") return "-";
  return val;
};

const isCompleteStatus = (value) => {
  const status = String(value || "").trim().toLowerCase();
  return status === "complete" || status === "completed";
};

const isDoneFlag = (value) => {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized === "done" || normalized === "true" || normalized === "completed" || value === true;
};

// row: the Job Sheet the detail is on (its paper is the last fallback; it was used here without being passed)
const pushDetailBatchRows = (detail, targetRows, row) => {
  const batches =
    Array.isArray(detail?.artWorkBatches) && detail.artWorkBatches.length > 0
      ? detail.artWorkBatches
      : [null];

  batches.forEach((batch, bIndex) => {
    const oQty = batch
      ? Number(batch.orderQty || batch.qty || batch.orderQuantity || 0)
      : Number(
        detail.orderQuantity ||
        detail.totalQuantity ||
        detail.orderQty ||
        detail.originalQty ||
        0
      );

    const productionQty = batch
      ? batch.productionQty !== undefined && batch.productionQty !== null
        ? batch.productionQty
        : ""
      : detail.productionQty !== undefined && detail.productionQty !== null
        ? detail.productionQty
        : "";

    const prodNum = Number(productionQty) || 0;

    const isManuallyClosed = Boolean(batch?.pendingQtyManuallyClosed || detail?.pendingQtyManuallyClosed);

    const savedPending = batch
      ? (batch.pendingQty !== undefined && batch.pendingQty !== null && batch.pendingQty !== ""
        ? Number(batch.pendingQty)
        : null)
      : (detail.pendingQty !== undefined && detail.pendingQty !== null && detail.pendingQty !== ""
        ? Number(detail.pendingQty)
        : null);

    const explicitOpeningPending = batch
      ? (batch.openingPendingQty !== undefined && batch.openingPendingQty !== null && batch.openingPendingQty !== ""
        ? Number(batch.openingPendingQty)
        : null)
      : (detail.openingPendingQty !== undefined && detail.openingPendingQty !== null && detail.openingPendingQty !== ""
        ? Number(detail.openingPendingQty)
        : null);

    // The server's pending before this sheet (what its production is checked against); worked out from the pending
    // after it only for a row without that figure
    let openingPendingQty = explicitOpeningPending;
    if (openingPendingQty === null && !isManuallyClosed && savedPending !== null) {
      openingPendingQty = prodNum > 0 && (savedPending + prodNum) <= oQty ? savedPending + prodNum : savedPending;
    }

    const hasPending = !isManuallyClosed && (explicitOpeningPending !== null
      ? explicitOpeningPending >= 0 && explicitOpeningPending < oQty
      : openingPendingQty !== null && openingPendingQty > 0 && openingPendingQty < oQty);
    // A row closed by hand has nothing pending: "(Closed)", its Pend/Exceed against 0 (TEAM's list)
    const baseQty = isManuallyClosed ? 0 : (hasPending ? openingPendingQty : oQty);

    const pendExceed = formatPendingExceedQty(baseQty, prodNum);
    const pendingQtyText = isManuallyClosed ? "(Closed)" : (hasPending ? `(${openingPendingQty.toLocaleString()} Pending)` : null);

    const rawJobType = String(detail.artWork || detail.jobType || "").toLowerCase();
    const isRepeat = rawJobType === "repeat" || rawJobType === "repeat job";
    const jobTypeLabel = isRepeat ? "Repeat Job" : "New Job";
    const jobTypeColor = isRepeat ? "#0073e9" : "#1BC5BD";

    const resolvedClient =
      detail.clientName ||
      detail.client ||
      detail.artWorkId?.client?.clientName ||
      detail.artWorkId?.client ||
      "-";

    targetRows.push({
      key: `${detail.artWorkNo || "art"}-${batch?.batchName || "default"}-${bIndex}`,
      sobNo: displayVal(detail.sobNo),
      artWorkNo: displayVal(detail.artWorkNo),
      jobTypeLabel,
      jobTypeColor,
      productName: displayVal(detail.productName),
      clientName: displayVal(resolvedClient),
      paper: displayVal(
        detail?.paperType?.name ||
        detail?.populatedArt?.salesOrderBookingId?.paperType?.name ||
        detail?.populatedArt?.paperType?.name ||
        row?.paperType?.name ||
        (Array.isArray(row?.paperTypes) && row.paperTypes[0]?.name) ||
        detail.paper
      ),
      gsm: displayVal(detail.gsm),
      poNo: displayVal(detail.poNo),
      ups: displayVal(batch?.ups ?? detail.ups),
      batchNo: (batch?.batchName && batch.batchName !== "N/A" && batch.batchName !== "-") ? batch.batchName : "",
      orderQty: oQty,
      pendingQtyText,
      productionQty: productionQty === "" ? "-" : productionQty,
      pendExceed,
    });
  });
};

const normId = (val) => {
  if (!val) return "";
  if (typeof val === "object") return val._id ? String(val._id) : "";
  return String(val);
};

const buildJobSheetExpandedRows = (row) => {
  const tableRows = [];
  const populatedArtWorks = Array.isArray(row?.artWork) ? row.artWork : [];

  (row?.artWorkDetails || []).forEach((detail, index) => {
    const artWorkObj = (typeof detail.artWorkId === "object" && detail.artWorkId) ? detail.artWorkId : null;
    const populatedArt =
      (typeof populatedArtWorks[0] === "object"
        ? populatedArtWorks.find((a) => normId(a._id) === normId(detail.artWorkId))
        : null) ||
      artWorkObj ||
      populatedArtWorks[index];

    const liveSobNo = populatedArt?.sobNo || populatedArt?.salesOrderBookingId?.sobNo || artWorkObj?.sobNo || artWorkObj?.salesOrderBookingId?.sobNo;
    const liveArtWorkNo =
      populatedArt?.artWorkNumber ||
      populatedArt?.salesOrderBookingId?.artWorkNumber ||
      artWorkObj?.artWorkNumber ||
      artWorkObj?.salesOrderBookingId?.artWorkNumber;

    const resolvedClient =
      detail.clientName ||
      populatedArt?.client?.clientName ||
      populatedArt?.salesOrderBookingId?.client?.clientName ||
      artWorkObj?.client?.clientName ||
      (typeof populatedArt?.client === "string" ? populatedArt.client : "");

    const awProduct = (populatedArt?.product && typeof populatedArt.product === "object")
      ? populatedArt.product
      : (artWorkObj?.product && typeof artWorkObj.product === "object"
        ? artWorkObj.product
        : (populatedArt?.salesOrderBookingId?.product && typeof populatedArt.salesOrderBookingId.product === "object"
          ? populatedArt.salesOrderBookingId.product
          : (artWorkObj?.salesOrderBookingId?.product && typeof artWorkObj.salesOrderBookingId.product === "object"
            ? artWorkObj.salesOrderBookingId.product
            : null)));
    const productGsm = (awProduct?.gsm !== undefined && awProduct?.gsm !== null && String(awProduct.gsm).trim() !== "") ? awProduct.gsm : null;
    const resolvedDetail = {
      ...detail,
      sobNo: (liveSobNo && liveSobNo !== "-") ? liveSobNo : detail.sobNo,
      artWorkNo: (liveArtWorkNo && liveArtWorkNo !== "-") ? liveArtWorkNo : (detail.artWorkNumber || detail.artWorkNo),
      clientName: (resolvedClient && resolvedClient !== "-") ? resolvedClient : (detail.clientName || "-"),
      gsm: (detail.gsm !== undefined && detail.gsm !== null && String(detail.gsm).trim() !== "" && String(detail.gsm).trim() !== "-")
        ? detail.gsm
        : (populatedArt?.gsm || populatedArt?.salesOrderBookingId?.gsm || productGsm || "-"),
      populatedArt,
    };
    pushDetailBatchRows(resolvedDetail, tableRows, row);
  });

  if (tableRows.length === 0) {
    const populatedArtWork =
      Array.isArray(row?.artWork) && typeof row.artWork[0] === "object" ? row.artWork : [];

    populatedArtWork.forEach((aw) => {
      const sob = aw?.salesOrderBookingId || {};
      pushDetailBatchRows(
        {
          sobNo: aw.sobNo || sob.sobNo,
          artWorkNo: sob.artWorkNumber || aw.artWorkNumber || aw.artWorkNo,
          artWork: aw.artWork || sob.artWork,
          clientName:
            aw?.client?.clientName ||
            sob?.client?.clientName ||
            (typeof aw?.client === "string" ? aw.client : "-"),
          productName:
            aw?.product?.productName ||
            aw?.productName ||
            sob?.product?.productName,
          paper: aw?.paperType?.name || aw?.paper || "-",
          gsm: aw?.gsm || sob?.gsm || aw?.product?.gsm || sob?.product?.gsm || "-",
          poNo: aw?.poNo || sob?.poNo,
          ups: aw?.ups,
          artWorkBatches: (aw?.batches || []).map((b) => ({
            batchName: b.batchName,
            orderQty: b.qty || b.orderQty || b.orderQuantity,
            pendingQty: b.calculatedPendingQty ?? b.pendingQty,
            pendingQtyManuallyClosed: Boolean(b.pendingQtyManuallyClosed),
            productionQty: b.productionQty,
            ups: b.ups,
          })),
          orderQuantity: aw.orderQuantity || aw.totalQuantity,
          pendingQty: aw.calculatedPendingQty ?? aw.pendingQty,
          pendingQtyManuallyClosed: Boolean(aw.pendingQtyManuallyClosed),
          productionQty: aw.productionQty,
        },
        tableRows,
        row
      );
    });
  }

  return tableRows;
};

// The list's rows are slim (GET /job-sheet-preparation/rows, every figure read for the whole page at once), in the
// names the columns, the actions and the popups read
const listUrl = rowsUrl("/job-sheet-preparation/rows");

/** Its ArtWorks approved of all ("2/3" on the row) */
const readinessOf = (row) => {
  const [ready, total] = String(row.artworkStatus || "0/0").split("/").map((n) => Number(n) || 0);
  return { ready, total, allReady: total > 0 && ready === total };
};

const joined = (list) => ([...new Set((list || []).filter((v) => v !== null && v !== undefined && v !== ""))].join(", ") || "-");

/** An opened row: its whole Job Sheet, read only then (one sheet, not the page's) */
const JobSheetExpandedRow = ({ id, showPendExceed }) => {
  const [sheet, setSheet] = useState(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    apiClient.get(`/job-sheet-preparation/${id}`)
      .then((res) => { if (live) setSheet(res?.data ?? null); })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [id]);
  if (!sheet) {
    return (
      <Box pl="40px" py={1}>
        <Text fontSize="xs" color="gray.500" fontStyle="italic">{failed ? "The Job Sheet's details could not be read." : "Loading..."}</Text>
      </Box>
    );
  }
  return <JobSheetExpandedBatchTable row={sheet} showPendExceed={showPendExceed} />;
};

const JobSheetExpandedBatchTable = ({ row, showPendExceed = true }) => {
  const tableRows = buildJobSheetExpandedRows(row);

  if (tableRows.length === 0) {
    return (
      <Box pl="40px" py={1} bg="transparent">
        <Text fontSize="xs" color="gray.500" fontStyle="italic">
          No artwork details for this job sheet.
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
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">SOB No.</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Artwork No.</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Job Type</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} minW="140px" maxW="200px" whiteSpace="normal">Product Name</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} minW="140px" maxW="200px" whiteSpace="normal">Client Name</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">PO No.</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Ups</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Batch No.</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Order Qty</Th>
            <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Prod Qty</Th>
            {showPendExceed && (
              <Th color="gray.700" fontSize="10px" textTransform="uppercase" fontStyle="italic" fontWeight="bold" py={1.5} px={2} whiteSpace="nowrap">Pend/Exceed</Th>
            )}
          </Tr>
        </Thead>
        <Tbody>
          {tableRows.map((r, index) => (
            <Tr key={r.key} bg={index % 2 === 0 ? "white" : "gray.50"} _hover={{ bg: "gray.100" }}>
              <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap">{r.sobNo}</Td>
              <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap">{r.artWorkNo}</Td>
              <Td py={1} px={2} fontSize="12px" whiteSpace="nowrap">
                <span style={{ color: r.jobTypeColor, fontSize: "11px", fontWeight: 500 }}>
                  {r.jobTypeLabel}
                </span>
              </Td>
              <Td py={1} px={2} fontSize="12px" color="black" minW="140px" maxW="200px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.2">{r.productName}</Td>
              <Td py={1} px={2} fontSize="12px" color="black" fontWeight={500} minW="140px" maxW="200px" whiteSpace="normal" wordBreak="break-word" lineHeight="1.2">{r.clientName}</Td>
              <Td py={1} px={2} fontSize="12px" color="black" whiteSpace="nowrap">{r.poNo}</Td>
              <Td py={1} px={2} fontSize="12px" color="black">{r.ups}</Td>
              <Td py={1} px={2} fontSize="12px" color="black">{r.batchNo}</Td>
              <Td py={1} px={2} fontSize="12px" color="black">
                <Text as="span">{r.orderQty}</Text>
                {r.pendingQtyText && (
                  <Text fontSize="10px" color="orange.600" fontWeight="bold" lineHeight="1" mt="1px">
                    {r.pendingQtyText}
                  </Text>
                )}
              </Td>
              <Td py={1} px={2} fontSize="12px" color="black">{r.productionQty}</Td>
              {showPendExceed && (
                <Td py={1} px={2} whiteSpace="nowrap">
                  <Text
                    fontWeight="bold"
                    color={r.pendExceed.color}
                    fontSize="12px"
                    display="inline-block"
                  >
                    {r.pendExceed.display}
                  </Text>
                </Td>
              )}
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
};

export default function JobSheetPreparation() {
  const { permission } = useUser();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isJobCardModalOpen, setIsJobCardModalOpen] = useState(false);
  // { row, message }: Complete refused for a side with no PDF, asking its reason
  const [noPdfAsk, setNoPdfAsk] = useState(null);
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();

  const [selectedRow, setSelectedRow] = useState(null);
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  const [categories, setCategories] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const [statusTab, setStatusTab] = useState("pending");

  // What the rows are asked with (a change reads the list again): the tab's status and the category
  const preFilters = { status: statusTab === "completed" ? "complete" : "pending", categoryId };

  useEffect(() => {
    const fetchFiltersData = async () => {
      try {
        // The Category filter's list (the app's own client: its sign-in and session rules)
        const jsonCat = await apiClient.get("/category?status=1&limit=500");
        if (jsonCat?.status && jsonCat.data) {
          const cats = Array.isArray(jsonCat.data.data) ? jsonCat.data.data : jsonCat.data;
          setCategories([...cats].sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        }
      } catch (err) {
        console.error("Failed to fetch filter options", err);
      }
    };
    fetchFiltersData();
  }, []);

  const handleCreateJobCard = async () => {
    setIsJobCardModalOpen(false);
    if (selectedRow?._id) {
      try {
        const response = await jobSheetService.createJobCardFromSheet(selectedRow._id);
        if (response.status) {
          showSuccess("Job Card created", `${response?.data?.jobCardNo || "The Job Card"} is made from ${selectedRow.jobCardNo || "the Job Sheet"}.`);
          navigate("/job-card-generate");
        }
      } catch (err) {
        console.error("Error creating job card:", err);
        showError("Job Card not created", err?.message || "The server did not make it. Try again.");
      }
    }
  };

  return (
    <>
      <Helmet>
        <title>Job Sheet Preparation | Parthoffset</title>
      </Helmet>
      {/* Uncomment if you want PageHeader */}
      {/* <PageHeader title="Job Sheet Preparation" subtitle="" pageTitle="Job Sheet Preparation" /> */}

      <ListingLayout
        columns={[
          { name: "Job Card No", value: "jobCardNo" },
          {
            name: "SOB ID",
            minW: "220px",
            maxW: "300px",
            value: (row) => joined(row.sobNumbers),
            render: (row) => {
              const sobNos = joined(row.sobNumbers);
              if (sobNos === "-") return "-";
              return (
                <Text
                  whiteSpace="normal"
                  wordBreak="break-word"
                  lineHeight="1.4"
                  fontSize="11px"
                >
                  {sobNos}
                </Text>
              );
            },
          },
          {
            name: "Job Type",
            fontSize: "11px",
            render: (row) => {
              const isRepeat = !!row.repeatJob;
              const color = isRepeat ? "#0073e9" : "#1BC5BD";
              const label = isRepeat ? "Repeat Job" : "New Job";
              return (
                <span style={{ color, fontSize: "11px", fontWeight: 500 }}>
                  {label}
                </span>
              );
            },
          },
          {
            name: "Category",
            value: (row) => joined(row.categoryNames),
          },
          {
            name: "Paper",
            value: (row) => joined(row.paperTypeNames),
            render: (row) => {
              const display = joined(row.paperTypeNames);
              if (display === "-") return "-";
              return (
                <Text
                  whiteSpace="normal"
                  wordBreak="break-word"
                  lineHeight="1.4"
                  fontSize="11px"
                >
                  {display}
                </Text>
              );
            },
          },
          {
            name: "GSM",
            value: (row) => joined(row.gsms),
          },
          {
            name: "Artwork Status",
            value: (row) => {
              const { ready, total } = readinessOf(row);
              return `${ready}/${total}`;
            },
          },
          {
            name: "Job Sheet Status",
            value: (row) => {
              const isComplete = isCompleteStatus(row.jobSheetStatus);

              // Every ArtWork approved (the server checks it again at Complete)
              const { allReady: isAllReady } = readinessOf(row);
              const blocked = !isComplete && row.status !== 3 && !isAllReady;

              return (
                  <Tooltip label={blocked ? "All artworks must be approved" : ""} isDisabled={!blocked} hasArrow placement="top" shouldWrapChildren>
                    <CustomButton
                      size="xs"
                      bg={isComplete ? "#1BC5BD" : "#EE9D01"}
                      color="white"
                      isDisabled={isComplete || row.status === 3 || !isAllReady}
                      onClick={() => {
                        setSelectedRow(row);
                        setIsModalOpen(true);
                      }}
                      _hover={{
                        bg: isComplete ? "#18a99f" : "#d88b01",
                        boxShadow: "md",
                      }}
                    >
                      {isComplete ? "Complete" : "Pending"}
                    </CustomButton>
                  </Tooltip>
              );
            },
          },
          {
            name: "Job Card Flag",
            value: (row) => {
              const isComplete = isCompleteStatus(row.jobSheetStatus);
              const isDone = isDoneFlag(row.jobCardFlag);

              const { allReady: isAllReady } = readinessOf(row);
              const withClient = Number(row.artworksWithClient) > 0;
              // Why it can't be made yet, on hover (TEAM's words)
              const why = !isComplete ? "Job Sheet Status must be Complete"
                : withClient ? "Approval Pending for associated ArtWorks"
                  : !isAllReady ? "All Artworks must be approved" : undefined;

              // Show "Create Job Card" button if not already done
              if (!isDone && row.status !== 3) {
                return (
                    <Tooltip label={why || ""} isDisabled={!why} hasArrow placement="top" shouldWrapChildren>
                      <CustomButton
                        size="xs"
                        bg="#EE9D01"
                        color="white"
                        isDisabled={!isComplete || !isAllReady}
                        onClick={() => {
                          setSelectedRow(row);
                          setIsJobCardModalOpen(true);
                        }}
                        _hover={{
                          bg: "#d88b01",
                          boxShadow: "md",
                        }}
                      >
                        {withClient ? "Approval Pending" : "Job Card"}
                      </CustomButton>
                    </Tooltip>
                );
              }

              // Otherwise show status
              return (
                <CustomButton
                  size="xs"
                  bg={isDone ? "#275B9B" : "#9ca3af"}
                  color="white"
                  isDisabled
                  _hover={{
                    bg: isDone ? "#1e497d" : "#9ca3af",
                  }}
                >
                  {isDone ? "Done" : "Pending"}
                </CustomButton>
              );
            },
          },
          { name: "Status", value: "status" },
        ]}
        url="/job-sheet-preparation"
        listUrl={listUrl}
        listRow={sheetRow}
        updateurl={"/job-sheet-preparation/update"}
        createurl={"/job-sheet-preparation/create"}
        deleteurl="/job-sheet-preparation"
        deleteMessage={
          "Cancel this Job Sheet? What it planned becomes pending again. It stays in Cancelled Records."
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        expandableRows
        renderExpandedRow={(row) => (
          <JobSheetExpandedRow
            id={row._id}
            showPendExceed={permission?.some(
              (p) => p.startsWith("pendingQty_") || p.startsWith("pendingQtyReportUpdated_")
            )}
          />
        )}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        preFilters={preFilters}
        status="all"
        extraButtonsLeft={
          <Select
            size="xs"
            fontSize="xs"
            w={{ base: "120px", lg: "150px" }}
            placeholder="All Categories"
            value={categoryId}
            onChange={(e) => {
              setCategoryId(e.target.value);
            }}
            bg="white"
            borderRadius="md"
            borderColor="#4C585B"
          >
            {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
          </Select>
        }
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
          </HStack>
        }
        createPermission={permission?.includes("jobSheetPreparation_create")}
        updatePermission={permission?.includes("jobSheetPreparation_update")}
        deletePermission={permission?.includes("jobSheetPreparation_delete")}
        viewPermission={true}
        ViewComponent={JobSheetPreparationUpdateForm}
        disableEditCondition={(row) => isDoneFlag(row.jobCardFlag)}
        disableDeleteCondition={(row) => isDoneFlag(row.jobCardFlag)}
        moduleName="jobSheetPreparation"
      />
      {/* job sheet preparation */}
      {/* Modal for changing Job Sheet Status */}
      <Modal isOpen={isModalOpen} onClose={() => setIsModalOpen(false)} closeOnOverlayClick={false}>
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Confirm Action</ModalHeader>
          <ModalBody>Do you want to change this Job Sheet Status?</ModalBody>
          <ModalFooter>
            <CustomButton
              size="sm"
              bg="#275B9B"
              color="white"
              onClick={async () => {
                setIsModalOpen(false);
                if (selectedRow?._id) {
                  try {
                    const newStatus =
                      isCompleteStatus(selectedRow.jobSheetStatus)
                        ? "pending"
                        : "complete";

                    const response = await jobSheetService.update(selectedRow._id, {
                      jobSheetStatus: newStatus,
                    });
                    if (response.status) {
                      showSuccess("Job Sheet status updated", `${selectedRow.jobCardNo || "The Job Sheet"} is ${newStatus === "complete" ? "complete" : "pending"}.`);
                    }
                    setReload((prev) => prev + 1); // refresh table
                  } catch (err) {
                    console.error("Error updating job sheet status", err);
                    // A printed side with no PDF read: completed only with the reason, as the form asks it
                    if (NO_PDF_REFUSAL.test(err?.message || "")) setNoPdfAsk({ row: selectedRow, message: err.message });
                    else showError("Status not changed", err?.message || "The server did not change it. Try again.");
                  }
                }
              }}
            >
              Yes
            </CustomButton>

            <CustomButton
              size="sm"
              bg="#1BC5BD"
              color="white"
              ml={3}
              onClick={() => setIsModalOpen(false)}
            >
              No
            </CustomButton>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <ReasonDialog
        isOpen={!!noPdfAsk}
        title="Complete without the PDF?"
        prompt={noPdfAsk?.message}
        placeholder="e.g. The client sends the back PDF with the next proof"
        confirmLabel="Complete with the reason"
        closeLabel="Back"
        colorScheme="orange"
        onClose={() => setNoPdfAsk(null)}
        onConfirm={async (reason) => {
          const row = noPdfAsk?.row;
          try {
            await jobSheetService.update(row._id, { jobSheetStatus: "complete", withoutPdfReason: reason });
            showSuccess("Job Sheet completed", `${row.jobCardNo || "The Job Sheet"} is complete, without the PDF: ${reason}`);
            setNoPdfAsk(null);
            setReload((prev) => prev + 1);
          } catch (err) {
            showError("Not completed", err?.message || "The server did not complete it. Try again.");
          }
        }}
      />

      {/* Modal for creating Job Card */}
      <Modal
        isOpen={isJobCardModalOpen}
        onClose={() => setIsJobCardModalOpen(false)}
        closeOnOverlayClick={false}
      >
        <ModalOverlay />
        <ModalContent>
          <ModalHeader>Create Job Card</ModalHeader>
          <ModalBody>
            Do you want to create a Job Card for this Job Sheet?
          </ModalBody>
          <ModalFooter>
            <CustomButton
              size="sm"
              bg="#275B9B"
              color="white"
              onClick={handleCreateJobCard}
            >
              Yes, Create
            </CustomButton>

            <CustomButton
              size="sm"
              bg="#1BC5BD"
              color="white"
              ml={3}
              onClick={() => setIsJobCardModalOpen(false)}
            >
              Cancel
            </CustomButton>

          </ModalFooter>
        </ModalContent>
      </Modal>
    </>
  );
}
//job sheet preparation