import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useUser } from "../../../Admin/context/UserContext";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import { Badge, Tooltip, IconButton, Link, useDisclosure, HStack, Select, Button, Text } from "@chakra-ui/react";
import { FiFilePlus, FiFileText } from "react-icons/fi";
import apiClient from "../../../api/client";
import { useCustomToast } from "../../../hooks/useCustomToast";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import JobCardDetailsPopup from "../components/JobCardDetailsPopup";

const serverUrl = import.meta.env.VITE_SERVER_URL;
import JobCardForm from "./JobCardGenerateForm";
import JobStatusFilter, { useJobStatus } from "../components/JobStatusFilter";

// The Job Card's status: the flow sets it, nobody picks it
const STATUS_CONFIG = {
  // Solid, in the colours of the ArtWork / Job Sheet lists' badges (owner 2026-11-18: one look)
  open: { color: "#DD6B20", label: "Open" },
  not_started: { color: "#3182CE", label: "Not started" },
  in_process: { color: "#9857FF", label: "In process" },
  stopped: { color: "#E53E3E", label: "Stopped" },
  completed: { color: "#1BC5BD", label: "Completed" },
  closed: { color: "#4A5568", label: "Closed" },
  cancelled: { color: "#E53E3E", label: "Cancelled" },
};


const normId = (val) => {
  if (!val) return "";
  if (typeof val === "object") return val._id ? String(val._id) : "";
  return String(val);
};

const resolveJobCardPaperTypes = (row) => {
  const details = (row?.artWorkDetails && row.artWorkDetails.length > 0)
    ? row.artWorkDetails
    : (row?.jobCardNo?.artWorkDetails || []);

  const populatedArtWorks = Array.isArray(row?.jobCardNo?.artWork)
    ? row.jobCardNo.artWork
    : (Array.isArray(row?.artWork) ? row.artWork : []);

  let papers = details.map((detail, index) => {
    const populatedArt =
      populatedArtWorks[index] ||
      (typeof populatedArtWorks[0] === "object"
        ? populatedArtWorks.find((a) => normId(a._id) === normId(detail.artWorkId || detail._id))
        : null);
    const sob = (populatedArt?.salesOrderBookingId && typeof populatedArt.salesOrderBookingId === "object") ? populatedArt.salesOrderBookingId : null;
    const orderReceived = (sob?.orderReceivedId && typeof sob.orderReceivedId === "object") ? sob.orderReceivedId : null;

    const livePaper =
      orderReceived?.paperType?.name ||
      sob?.paperType?.name ||
      populatedArt?.paperType?.name ||
      detail.paper ||
      populatedArt?.paper;

    if (livePaper && livePaper !== "-" && livePaper !== "null" && livePaper !== "undefined") {
      return String(livePaper).trim();
    }
    return null;
  }).filter(Boolean);

  if (papers.length === 0 && populatedArtWorks.length > 0) {
    papers = populatedArtWorks.map((aw) => {
      if (typeof aw !== "object" || !aw) return null;
      const sob = (aw?.salesOrderBookingId && typeof aw.salesOrderBookingId === "object") ? aw.salesOrderBookingId : null;
      const orderReceived = (sob?.orderReceivedId && typeof sob.orderReceivedId === "object") ? sob.orderReceivedId : null;
      const livePaper =
        orderReceived?.paperType?.name ||
        sob?.paperType?.name ||
        aw?.paperType?.name ||
        aw?.paper;
      if (livePaper && livePaper !== "-" && livePaper !== "null" && livePaper !== "undefined") {
        return String(livePaper).trim();
      }
      return null;
    }).filter(Boolean);
  }

  const uniquePapers = [...new Set(papers)];
  if (uniquePapers.length > 0) {
    return uniquePapers.join(", ");
  }

  return (
    row?.paperType?.name ||
    row?.jobCardNo?.paperType?.name ||
    (row?.paperTypes?.length ? row.paperTypes.map((pt) => pt.name).filter(Boolean).join(", ") : "-") ||
    "-"
  );
};

/**
 * The Job Card list. As Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, a stage
 * of Manufacturing): View and Edit open the job's plan, and its MR is made there (the row only opens it once made)
 */
export default function JobCardGenerate({ planning = false }) {
  const { permission, isSuperAdmin } = useUser();
  // Whoever may read MRs opens a Job Card's from its row
  const { hasPermission } = usePermission();
  const canSeeMr = hasPermission("materialRequisition_read");
  const navigate = useNavigate();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const { showSuccess, showError } = useCustomToast();
  const mayUpdate = isSuperAdmin || permission?.includes("jobcardgenerate_update");
  const [sending, setSending] = useState(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Job Card Details Popup state
  const { isOpen: isDetailsOpen, onOpen: onDetailsOpen, onClose: onDetailsClose } = useDisclosure();
  const [selectedJobCardId, setSelectedJobCardId] = useState(null);

  const [categories, setCategories] = useState([]);
  const [, setPaperTypes] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const statusFilter = useJobStatus(categoryId);
  const preFilters = { ...statusFilter.preFilters };
  if (categoryId) preFilters.category = categoryId;

  useEffect(() => {
    const fetchFiltersData = async () => {
      try {
        const headers = { 'Authorization': `Bearer ${localStorage.getItem('admin_accessToken')}` };
        
        const [resCat, resPaper] = await Promise.all([
          fetch(`${serverUrl}/category?status=1&limit=500`, { headers }),
          fetch(`${serverUrl}/paper-type?status=1&limit=1000`, { headers })
        ]);
        
        const jsonCat = await resCat.json();
        const jsonPaper = await resPaper.json();
        
        if (jsonCat.status && jsonCat.data) {
          const cats = Array.isArray(jsonCat.data.data) ? jsonCat.data.data : jsonCat.data;
          setCategories(cats.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        }
        if (jsonPaper.status && jsonPaper.data) {
          const papers = Array.isArray(jsonPaper.data.data) ? jsonPaper.data.data : jsonPaper.data;
          setPaperTypes(papers.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        }
      } catch (err) {
        console.error("Failed to fetch filter options", err);
      }
    };
    fetchFiltersData();
  }, []);

  // Handle Job Card Number click to open details popup
  const handleJobCardClick = (row) => {
    setSelectedJobCardId(row._id);
    onDetailsOpen();
  };

  // Owner 2026-11-11: a Job Card's MR is made by its Create MR here, with all the material the Job Card works out; it
  // then waits on Review. Once made, the icon opens it
  const createMr = async (row) => {
    setSending(row._id);
    try {
      const res = await apiClient.post(`/job-card-generate/${row._id}/mr`, {});
      showSuccess("MR made", `${res?.data?.number || "Its MR"}: it waits on Review`);
      setReload((r) => r + 1);
    } catch (err) {
      showError("MR not made", err.response?.data?.message || err.message || "Could not make its MR");
    } finally {
      setSending(null);
    }
  };
  const materialAction = (row) => {
    if (row.materialRequisitionId) {
      return canSeeMr ? (
        <Tooltip label="Open its MR" placement="top" hasArrow>
          <IconButton icon={<FiFileText />} size="xs" variant="ghost" colorScheme="blue" onClick={() => navigate(`/admin/inventory/material-requisition/${row.materialRequisitionId}`)} aria-label="Open its MR" />
        </Tooltip>
      ) : null;
    }
    if (!planning && ["draft", "in_planning"].includes(row.demandStatus) && mayUpdate && row.jobCardStatus === "open") {
      return (
        <Tooltip label="Create MR: all the material this Job Card needs, sent to Review" placement="top" hasArrow>
          <IconButton icon={<FiFilePlus />} size="xs" variant="ghost" colorScheme="green" isLoading={sending === row._id} onClick={() => createMr(row)} aria-label="Create MR" />
        </Tooltip>
      );
    }
    return null;
  };

  return (
    <>
      <Helmet>
        <title>{planning ? "Production Planning" : "Job Card Scheduling"} | Parthoffset</title>
      </Helmet>

      <ListingLayout
        data-print-hide="true"
        columns={[
          {
            name: "Jobcard Number",
            value: ["jobCardNo", "jobCardNo"],
            width: "110px",
            render: (row) => {
              const jobCardNo = row.jobCardNo?.jobCardNo || "-";
              return (
                <Link
                  color="blue.600"
                  fontWeight="medium"
                  fontSize="12px"
                  cursor="pointer"
                  _hover={{ textDecoration: "underline", color: "blue.700" }}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleJobCardClick(row);
                  }}
                >
                  {jobCardNo}
                </Link>
              );
            },
          },
          {
            name: "SOB ID",
            width: "105px",
            value: (row) => {
              const details = row.artWorkDetails || [];
              const sobNos = [...new Set(details.map((d) => d.sobNo).filter(Boolean))];
              return sobNos.join(", ") || "-";
            },
            // A gang job's five SOBs: two lines at most, the rest on hover, so the status stays on screen
            render: (row) => {
              const sobNos = [...new Set((row.artWorkDetails || []).map((d) => d.sobNo).filter(Boolean))].join(", ") || "-";
              return <Text fontSize="11px" noOfLines={2} maxW="16rem" whiteSpace="normal" title={sobNos}>{sobNos}</Text>;
            },
          },
          {
            name: "Job Type",
            width: "90px",
            render: (row) => {
              const details = (row.artWorkDetails && row.artWorkDetails.length > 0) ? row.artWorkDetails : (row.jobCardNo?.artWorkDetails || []);
              const types = details.map((d) => String(d.artWork || d.jobType || "").toLowerCase());
              const isRepeat = types.some((t) => t === "repeat" || t === "repeat job");
              const color = isRepeat ? "#0073e9" : "#1BC5BD";
              const label = isRepeat ? "Repeat Job" : "New Job";
              return (
                <span style={{ color, fontSize: "11px", fontWeight: 500 }}>
                  {label}
                </span>
              );
            },
          },
          { name: "Category", value: ["category", "name"], width: "80px" },
          {
            name: "Paper Type",
            value: (row) => resolveJobCardPaperTypes(row),
            width: "100px",
            render: (row) => {
              const display = resolveJobCardPaperTypes(row);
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
          { name: "Date", value: "date", width: "85px", render: (row) => formatDate(row.date) },
          {
            name: "Job Card Status",
            value: "jobCardStatus",
            width: "100px",
            render: (row) => {
              const config = STATUS_CONFIG[row.jobCardStatus] || STATUS_CONFIG.open;
              return (
                <Badge
                  variant="solid"
                  bg={config.color}
                  color="white"
                  fontSize="10px"
                  px={2}
                  py={0.5}
                  borderRadius="md"
                  textTransform="none"
                  data-status={row.jobCardStatus}
                >
                  {config.label}
                </Badge>
              );
            },
          },
          {
            name: "Status",
            width: "75px",
            render: (row) => {
              const v = row.status;
              const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
              const label = v === 0 ? "Inactive" : v === 1 ? "Active" : "Deleted";
              return <span style={{ color, fontSize: "11px", fontWeight: 500 }}>{label}</span>;
            }
          },
        ]}
        url={`${serverUrl}/job-card-generate?join=jobCardNo,category,paperType`}
        updateurl={planning ? "/manufacturing/production-planning/edit" : "/job-card-generate/update"}
        viewurl={planning ? "/manufacturing/production-planning" : null}
        jobSheetStyle
        createurl={"/job-card-generate/create"}
        deleteurl={`${serverUrl}/job-card-generate`}
        deleteMessage="Deleting this job card may affect related records. Proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={[
          "jobCardNo.jobCardNo",
          "artWorkDetails.sobNo",
          "artWorkDetails.paper",
          "category.name",
          "paperType.name",
          "jobCardStatus",
        ]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        preFilters={preFilters}
        status={statusFilter.listStatus}
        extraButtons={
          // As the ArtWork list: search, then All Categories, then the status tabs
          <HStack spacing={2} w="auto">
            <Select
              size="xs"
              fontSize="xs"
              w={{ base: "120px", lg: "150px" }}
              placeholder="All Categories"
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              bg="white"
              borderRadius="md"
              borderColor="#4C585B"
            >
              {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </Select>
            <JobStatusFilter filter={statusFilter} />
          </HStack>
        }
        createPermission={false}
        updatePermission={permission?.includes("jobcardgenerate_update")}
        deletePermission={permission?.includes("jobcardgenerate_delete")}
        viewPermission={true}
        ViewComponent={planning ? undefined : JobCardForm}
        // Its plan changes while it is open (then its Operation Cards keep it)
        disableEditCondition={(row) => (planning ? row.jobCardStatus?.toLowerCase() !== "open" : ["completed", "closed"].includes(row.jobCardStatus?.toLowerCase()))}
        disableDeleteCondition={() => false}
        moduleName="jobCardGenerate"
        renderExtraActions={materialAction}
      />

      {/* Job Card Details Popup */}
      <JobCardDetailsPopup
        isOpen={isDetailsOpen}
        onClose={onDetailsClose}
        jobCardId={selectedJobCardId}
      />
    </>
  );
}
