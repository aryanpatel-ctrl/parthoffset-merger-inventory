import { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useUser } from "../../../Admin/context/UserContext";
import { usePermission } from "../../../hooks/usePermission";
import ListingLayout from "../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import { Badge, Tooltip, IconButton, Link, useDisclosure, HStack, Select, Text } from "@chakra-ui/react";
import { FiFileText } from "react-icons/fi";
import { formatDateForDisplay as formatDate } from "../../../utils/dateHelpers";
import JobCardDetailsPopup from "../components/JobCardDetailsPopup";
import apiClient from "../../../api/client";
import JobStatusFilter, { JOB_STATUS_COLOUR, jobStatusLabel, useJobStatus } from "../components/JobStatusFilter";
// One paper-type reading for every Job Card list, popup and print (the report's and the print's)
import { resolveJobCardPaperTypes } from "../components/JobCardPrintView";

/**
 * The Job Card list, as Production Planning (owner 2026-11-19: Job Card Scheduling becomes Production Planning, a stage
 * of Manufacturing): View and Edit open the job's plan, and its MR is made there (the row only opens it once made)
 */
export default function JobCardGenerate() {
  const { permission } = useUser();
  // Whoever may read MRs opens a Job Card's from its row
  const { hasPermission } = usePermission();
  const canSeeMr = hasPermission("materialRequisition_read");
  const navigate = useNavigate();
  const [selectedRows, setSelectedRows] = useState([]);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // Job Card Details Popup state
  const { isOpen: isDetailsOpen, onOpen: onDetailsOpen, onClose: onDetailsClose } = useDisclosure();
  const [selectedJobCardId, setSelectedJobCardId] = useState(null);

  const [categories, setCategories] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const statusFilter = useJobStatus(categoryId);
  const preFilters = { ...statusFilter.preFilters };
  if (categoryId) preFilters.category = categoryId;

  useEffect(() => {
    const fetchFiltersData = async () => {
      try {
        const jsonCat = await apiClient.get("/category?status=1&limit=500");
        if (jsonCat?.status && jsonCat.data) {
          const cats = Array.isArray(jsonCat.data.data) ? jsonCat.data.data : jsonCat.data;
          setCategories(cats.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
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

  // Its MR is made on its plan page (Create MR); once made, the row's icon opens it
  const materialAction = (row) => {
    if (row.materialRequisitionId && canSeeMr) {
      return (
        <Tooltip label="Open its MR" placement="top" hasArrow>
          <IconButton icon={<FiFileText />} size="xs" variant="ghost" colorScheme="blue" onClick={() => navigate(`/admin/inventory/material-requisition/${row.materialRequisitionId}`)} aria-label="Open its MR" />
        </Tooltip>
      );
    }
    return null;
  };

  return (
    <>
      <Helmet>
        <title>Production Planning | Parthoffset</title>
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
            // An older card of several SOBs: two lines at most, the rest on hover, so the status stays on screen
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
            // The flow sets it, nobody picks it; its words are the status registry's, its colour the tabs' (one map)
            render: (row) => (
              <Badge
                variant="solid"
                bg={JOB_STATUS_COLOUR[row.jobCardStatus] || JOB_STATUS_COLOUR.open}
                color="white"
                fontSize="10px"
                px={2}
                py={0.5}
                borderRadius="md"
                textTransform="none"
                data-status={row.jobCardStatus}
              >
                {jobStatusLabel(row.jobCardStatus)}
              </Badge>
            ),
          },
        ]}
        url="/job-card-generate?join=jobCardNo,category,paperType"
        updateurl="/manufacturing/production-planning/edit"
        viewurl="/manufacturing/production-planning"
        jobSheetStyle
        createurl={"/job-card-generate/create"}
        deleteurl="/job-card-generate"
        deleteMessage="Deleting this job card may affect related records. Proceed?"
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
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
        // Its plan changes while it is open (then its Operation Cards keep it); only an open card is cancelled (its lifecycle)
        disableEditCondition={(row) => row.jobCardStatus?.toLowerCase() !== "open"}
        disableDeleteCondition={(row) => row.jobCardStatus?.toLowerCase() !== "open"}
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
