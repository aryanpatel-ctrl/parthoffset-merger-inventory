import { useState, useEffect, useMemo, useRef } from "react";
import { useLocation } from "react-router-dom";
import {
  Box,
  Tooltip,
  Flex,
  Tag,
  Alert,
  AlertIcon,
  AlertTitle,
  AlertDescription,
  CloseButton,
  Text,
  HStack,
  Select,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverBody,
  PopoverArrow,
  IconButton,
  Badge,
  VStack,
  Divider,
  Button,
  useToast,
} from "@chakra-ui/react";
import { FaBell } from "react-icons/fa";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";
import { capitalizeStatus } from "../../../../utils";
import { productionService } from "../../../../api/services/production.service";
import { fetchCachedDropdown } from "../../../../hooks/useDropdownData";
const serverUrl = import.meta.env.VITE_SERVER_URL;
import ArtWorkUpdateForm from "./ArtWorkUpdateForm";
import CancelApprovalModal from "./CancelApprovalModal";

export default function ArtWork() {
  const { permission, user, isSuperAdmin } = useUser();
  const location = useLocation();
  const toast = useToast({ position: "top-right" });

  const isAdminOrSuperAdmin = useMemo(() => {
    if (isSuperAdmin) return true;
    if (!user || !user.roles) return false;
    const userRoles = Array.isArray(user.roles) ? user.roles : [user.roles];
    return userRoles.some((role) => {
      const roleName = typeof role === "object" ? role?.roleName : role;
      return String(roleName || "").toLowerCase().includes("admin");
    });
  }, [user, isSuperAdmin]);

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [selectedArtworkForCancel, setSelectedArtworkForCancel] = useState(null);
  const [isCancelModalOpen, setIsCancelModalOpen] = useState(false);

  const handleCancelClick = (row) => {
    const status = row.artWorkStatus?.toLowerCase();
    const isApproved = status === "approved";
    const isApprovalPending = ["approval_pending", "approval pending"].includes(status);
    if (isApproved || isApprovalPending) {
      setSelectedArtworkForCancel(row);
      setIsCancelModalOpen(true);
      return true;
    }
    return false;
  };
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  const [categories, setCategories] = useState([]);
  const [paperTypes, setPaperTypes] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const [paperTypeId, setPaperTypeId] = useState("");

  const resolveTab = (t) => {
    if (!t) return "pending";
    const lower = String(t).toLowerCase();
    if (lower === "approval_pending" || lower === "approval" || lower === "sent for approval") return "approval_pending";
    if (lower === "approved" || lower === "complete" || lower === "completed") return "approved";
    if (lower === "correction_required" || lower === "correction") return "correction_required";
    if (lower === "rejected") return "rejected";
    return "pending";
  };

  const [statusTab, setStatusTab] = useState(resolveTab(location.state?.activeTab));

  useEffect(() => {
    if (location.state?.activeTab) {
      setStatusTab(resolveTab(location.state.activeTab));
    }
  }, [location.state?.activeTab]);

  const preFilters = {};
  if (categoryId) preFilters.category = categoryId;
  if (paperTypeId) preFilters.paperType = paperTypeId;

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

  useEffect(() => {
    const fetchCategoriesAndPaperTypes = async () => {
      try {
        const [catsRaw, papersRaw] = await Promise.all([
          fetchCachedDropdown('/category', { status: 1, limit: 500 }),
          fetchCachedDropdown('/paper-type', { status: 1, limit: 1000 })
        ]);
        const cats = Array.isArray(catsRaw?.data) ? catsRaw.data : (Array.isArray(catsRaw) ? catsRaw : []);
        const papers = Array.isArray(papersRaw?.data) ? papersRaw.data : (Array.isArray(papersRaw) ? papersRaw : []);
        
        if (cats.length > 0) {
          setCategories(cats.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        }
        if (papers.length > 0) {
          setPaperTypes(papers.sort((a, b) => (a.name || "").localeCompare(b.name || "")));
        }
      } catch (err) {
        console.error("Failed to fetch dropdown data", err);
      }
    };
    fetchCategoriesAndPaperTypes();
  }, [reload]);

  return (
    <>
      <Helmet>
        <title>Art Work | Parthoffset</title>
      </Helmet>
      
      {/* Notification bar replaced by Bell Icon */}

      {/* <PageHeader title="Permissions" subtitle="" pageTitle="Permissions" /> */}
      <ListingLayout
        columns={[
          {
            name: "Art Work No",
            render: (row) => {
              return row.artWorkNumber || "-";
            },
          },
          // { name: "Client Artwork No", value: "clientArtWorkNumber" },
          { name: "Sob No", value: "sobNo" },
          { name: "Date", value: "date", render: (row) => formatDate(row.date) },
          { name: "Client", value: ["client", "clientName"] },
          { name: "Product", value: ["product", "productName"] },
          { name: "Category", value: ["category", "name"] },
          { name: "Quantity", value: "totalQuantity" },
          {
            name: "Job Type",
            fontSize: "11px",
            render: (row) => {
              const val = String(row.artWork || row.jobType || row.salesOrderBookingId?.artWork || "").toLowerCase();
              const isRepeat = val === "repeat" || val === "repeat job";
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
                  bg = "#FFA800";
                  break;
                case "approval_pending":
                  bg = "#9857FF";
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
          {
            name: "Status",
            render: (row) => {
              const v = row.status;
              const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
              const label = v === 0 ? "Inactive" : v === 1 ? "Active" : "Deleted";
              return <span style={{ color, fontSize: "12px", fontWeight: 500 }}>{label}</span>;
            }
          },
        ]}
        url={`${serverUrl}/art-work/?join=client,product,category,salesOrderBookingId`}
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
        searchFields={[
          "artWorkNo",
          "sobNo",
          "poNo",
          "date",
          "artWorkStatus",
          "artWorkNumber",
          "clientArtWorkNumber",
          "client.clientName",
          "product.productName",
          "category.name",
        ]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        preFilters={preFilters}
        status={statusTab === "deleted" ? "deleted" : "all"}
        extraButtons={
          <HStack spacing={2} w="auto">
            <Select 
              size="xs" 
              fontSize="xs"
              w={{ base: "120px", lg: "150px" }}
              placeholder="All Categories" 
              value={categoryId} 
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPaperTypeId(""); // Reset paper type when category changes
              }}
              bg="white"
              borderRadius="md"
              borderColor="#4C585B"
            >
              {categories.map((c) => <option key={c._id} value={c._id}>{c.name}</option>)}
            </Select>
            <Select 
              size="xs" 
              fontSize="xs"
              w={{ base: "120px", lg: "150px" }}
              placeholder="All Paper Types" 
              value={paperTypeId} 
              onChange={(e) => setPaperTypeId(e.target.value)}
              bg="white"
              borderRadius="md"
              borderColor="#4C585B"
              isDisabled={!categoryId && paperTypes.length > 0} // Optional: disable if no category selected
            >
              {paperTypes
                .filter(p => {
                  if (!categoryId) return true;
                  const cat = categories.find(c => c._id === categoryId);
                  if (!cat) return true;
                  const allowed = (cat.allowedPaperTypes || []).map(id => typeof id === "object" ? String(id._id || id) : String(id));
                  return allowed.length === 0 || allowed.includes(String(p._id));
                })
                .map((p) => <option key={p._id} value={p._id}>{p.name}</option>)
              }
            </Select>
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
            </HStack>
          </HStack>
        }
        extraButtonsRight={null}
        createPermission={false}
        updatePermission={permission?.includes("artWork_update")}
        deletePermission={permission?.includes("artWork_delete")}
        viewPermission={true}
        ViewComponent={ArtWorkUpdateForm}
        disablePermission={!permission?.includes("artWork_delete")}
        disableEditCondition={(row) => {
          const isComplete = row.artWorkStatus?.toLowerCase() === "complete";
          const isApproved = row.artWorkStatus?.toLowerCase() === "approved";

          if (isApproved) return !isAdminOrSuperAdmin;
          if (isComplete) return true;
          return false;
        }}
        disableDeleteCondition={() => {
          return false;
        }}
        hideDeleteCondition={(row) => {
          const isApproved = row.artWorkStatus?.toLowerCase() === "approved";
          if (isApproved) return !isAdminOrSuperAdmin;
          return false;
        }}
        onCancelClick={handleCancelClick}
        renderExtraActions={(row) => {
          const isRedStatus = ["rejected", "correction_required"].includes(row.artWorkStatus?.toLowerCase());
          const isApproved = row.correctionInformation?.markAsFinalRevision || row.artWorkStatus?.toLowerCase() === "approved";
          const isPending =
            row.sendForApproval?.status === "yes" ||
            row.correctionInformation?.correctionRequire === "yes";

          if (!isApproved && !isPending && !isRedStatus) return null;

          let color = "#FFA800";
          if (isApproved) {
            color = "#1BC5BD";
          } else if (isRedStatus) {
            color = "#E53E3E";
          } else if (row.sendForApproval?.status === "yes") {
            color = "#9857FF";
          }

          let label = "";
          if (isApproved) {
            label = "Approved";
          } else if (row.artWorkStatus?.toLowerCase() === "rejected") {
            label = "Rejected";
          } else if (row.artWorkStatus?.toLowerCase() === "correction_required") {
            label = "Correction Required";
          } else if (row.sendForApproval?.status === "yes" && row.correctionInformation?.correctionRequire === "yes") {
            label = "Sent for Approval & Correction Required";
          } else if (row.sendForApproval?.status === "yes") {
            label = "Sent for Approval";
          } else if (row.correctionInformation?.correctionRequire === "yes") {
            label = "Correction Required";
          }


          return (
            <Flex align="center">
              <Tooltip label={label} hasArrow placement="top">
                <Box
                  display="block"
                  width="12px"
                  height="12px"
                  borderRadius="50%"
                  backgroundColor={color}
                  cursor="pointer"
                  transition="transform 0.2s"
                  _hover={{ transform: "scale(1.2)" }}
                />
              </Tooltip>
            </Flex>
          );
        }}
         moduleName="artWork"
      />

      {/* Cancel Approval Modal */}
      <CancelApprovalModal
        isOpen={isCancelModalOpen}
        onClose={() => {
          setIsCancelModalOpen(false);
          setSelectedArtworkForCancel(null);
        }}
        artwork={selectedArtworkForCancel}
        onSuccess={(updatedArtwork) => {
          setReload((prev) => prev + 1);
          const targetStatus = (updatedArtwork?.artWorkStatus || "").toLowerCase();
          if (["approval_pending", "approval pending"].includes(targetStatus)) {
            setStatusTab("approval_pending");
          } else if (targetStatus === "pending") {
            setStatusTab("pending");
          }
        }}
      />
    </>
  );
}


//artwork
