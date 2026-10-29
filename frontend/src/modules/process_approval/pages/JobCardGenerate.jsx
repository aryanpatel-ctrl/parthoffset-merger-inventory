import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useUser } from "../../../Admin/context/UserContext";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import { Badge, Tooltip, IconButton, Link, useDisclosure, HStack, Select, Button, Text } from "@chakra-ui/react";
import { FiFileText } from "react-icons/fi";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import { materialRequisitionService } from "../../../api/services";
import { useCustomToast } from "../../../hooks/useCustomToast";
import JobCardDetailsPopup from "../components/JobCardDetailsPopup";

const serverUrl = import.meta.env.VITE_SERVER_URL;
import JobCardForm from "./JobCardGenerateForm";

// Status configuration for colors and labels
const STATUS_CONFIG = {
  pending: { color: "orange", label: "Pending", bgColor: "orange.50", textColor: "orange.600" },
  stock_available: { color: "green", label: "Stock Available", bgColor: "green.50", textColor: "green.600" },
  stock_shortfall: { color: "red", label: "Stock Shortfall", bgColor: "red.50", textColor: "red.600" },
  complete: { color: "teal", label: "Complete", bgColor: "teal.50", textColor: "teal.600" },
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

export default function JobCardGenerate() {
  const { permission, isSuperAdmin } = useUser();
  const navigate = useNavigate();
  const { showSuccess, showError } = useCustomToast();
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);
  const [creatingMR, setCreatingMR] = useState(null); // Track which row is creating MR

  // Job Card Details Popup state
  const { isOpen: isDetailsOpen, onOpen: onDetailsOpen, onClose: onDetailsClose } = useDisclosure();
  const [selectedJobCardId, setSelectedJobCardId] = useState(null);

  const [categories, setCategories] = useState([]);
  const [, setPaperTypes] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const [statusTab, setStatusTab] = useState("pending");

  const preFilters = {};
  if (categoryId) preFilters.category = categoryId;

  if (statusTab === "deleted") {
    preFilters.status = 2;
  } else if (statusTab === "pending") {
    preFilters.status = 1;
    preFilters.jobCardStatus = { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] };
  } else if (statusTab === "completed") {
    preFilters.status = 1;
    preFilters.jobCardStatus = { $in: ["complete", "completed", "done", "Done", "Complete", "Completed"] };
  }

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

  // Handler for creating MR from list
  const handleCreateMR = async (row) => {
    if (row.mrCreated) {
      showError("Error", "Material Requisition already exists for this Job Card");
      return;
    }

    setCreatingMR(row._id);
    try {
      const response = await materialRequisitionService.createSimpleFromJobCard(row._id, {
        urgencyLevel: "normal",
        remarks: `Auto-generated from Job Card`,
      });

      if (response.status || response.data) {
        const mrData = response.data?.data || response.data;
        showSuccess("Success", `Material Requisition ${mrData?.requisitionNo || ""} created successfully`);

        // Reload the list to reflect mrCreated change
        setReload(prev => prev + 1);

        // Open the newly created MR in edit mode
        navigate(`/admin/inventory/material-requisition/edit/${mrData?._id}`);
      } else {
        showError("Error", "Failed to create Material Requisition");
      }
    } catch (err) {
      console.error("Error creating MR from Job Card:", err);
      showError("Error", err.response?.data?.message || err.message || "Failed to create Material Requisition");
    } finally {
      setCreatingMR(null);
    }
  };

  return (
    <>
      <Helmet>
        <title>Job Card Scheduling | Parthoffset</title>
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
              const s = (row.jobCardStatus || "pending").toLowerCase();
              const config = STATUS_CONFIG[s] || STATUS_CONFIG.pending;
              return (
                <Badge
                  colorScheme={config.color}
                  variant="subtle"
                  fontSize="10px"
                  px={2}
                  py={0.5}
                  borderRadius="full"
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
        updateurl={"/job-card-generate/update"}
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
        status={statusTab === "deleted" ? "deleted" : "all"}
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
        createPermission={false}
        updatePermission={permission?.includes("jobcardgenerate_update")}
        deletePermission={permission?.includes("jobcardgenerate_delete")}
        viewPermission={true}
        ViewComponent={JobCardForm}
        disableEditCondition={(row) =>
          row.jobCardStatus?.toLowerCase() === "complete"
        }
        disableDeleteCondition={() => false}
        moduleName="jobCardGenerate"
        showStatus={true}
        statusItems="jobCard"
        renderExtraActions={(row) =>
          isSuperAdmin ? (
            <Tooltip
              label={row.mrCreated ? "MR already exists" : "Create Material Requisition"}
              placement="top"
              hasArrow
            >
              <IconButton
                icon={<FiFileText />}
                size="xs"
                variant="ghost"
                colorScheme={row.mrCreated ? "gray" : "blue"}
                isDisabled={row.mrCreated || creatingMR === row._id}
                isLoading={creatingMR === row._id}
                onClick={() => handleCreateMR(row)}
                aria-label="Create Material Requisition"
              />
            </Tooltip>
          ) : null
        }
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
