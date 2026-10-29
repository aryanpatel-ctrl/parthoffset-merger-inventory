//OrderReceived.jsx//
import { useState, useEffect, useMemo } from "react";
import { HStack, Select, Button, Modal, ModalOverlay, ModalContent, ModalHeader, ModalCloseButton, ModalBody, Text, Badge, Box, VStack, Flex, Icon } from "@chakra-ui/react";
import { BiPlus, BiRevision, BiGitBranch } from "react-icons/bi";
import { useNavigate, useLocation } from "react-router-dom";
import { useUser } from "../../../../Admin/context/UserContext";
import { useApiCall } from "../../../../Admin/context/ApiCallContext";
import { useMasterData } from "../../../../Admin/context/MasterDataContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import PageHeader from "../../../../Admin/components/PageHeader";
import { Helmet } from "react-helmet";
import OrderReceivedForm from "./OrderReceivedForm";
import RepeatJobSetupModal from "./components/RepeatJobSetupModal";
import { TruncatedText } from "../../../../Admin/components/TableComponent";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";
const serverUrl = import.meta.env.VITE_SERVER_URL;

const getId = (value) => {
  if (!value) return "";
  if (typeof value === "object") return String(value._id || value.id || "");
  return String(value);
};

export default function OrderReceived() {
  const { permission, isSuperAdmin, user } = useUser();
  const isAdmin = Boolean(
    isSuperAdmin ||
    user?.roles?.some((r) => {
      const name = (typeof r === "object" ? (r?.roleName || r?.name) : r) || "";
      return String(name).toLowerCase().replace(/\s/g, "").includes("admin");
    }) ||
    (typeof user?.roleName === "string" && user.roleName.toLowerCase().includes("admin"))
  );
  const { callApi } = useApiCall();
  const navigate = useNavigate();

  const [isJobTypeModalOpen, setIsJobTypeModalOpen] = useState(false);
  const [isRepeatSetupModalOpen, setIsRepeatSetupModalOpen] = useState(false);

  const handleCreateClick = () => {
    setIsJobTypeModalOpen(true);
  };

  const handleSelectJobType = (type) => {
    setIsJobTypeModalOpen(false);
    if (type === "new") {
      navigate("/admin/order-received/create?jobType=new");
    } else if (type === "repeat") {
      setIsRepeatSetupModalOpen(true);
    }
  };

  const handleRepeatProceed = (setupData) => {
    const {
      date, productId, categoryId, clientId, paperTypeId, paperTypeLabel,
      gsm, gsmBaseline, gsmChangeReason, gsmEffectiveDate,
      artWorkNumber, totalQuantity, size,
      rate, rateBaseline, rateChangeReason, rateEffectiveDate,
      jobCardNo
    } = setupData;
    const params = new URLSearchParams();
    params.set("jobType", "repeat");
    if (date) params.set("date", date);
    if (productId) params.set("productId", productId);
    if (categoryId) params.set("categoryId", categoryId);
    if (clientId) params.set("clientId", clientId);
    if (paperTypeId) params.set("paperTypeId", paperTypeId);
    if (paperTypeLabel) params.set("paperTypeLabel", paperTypeLabel);
    if (gsm) params.set("gsm", gsm);
    if (gsmBaseline) params.set("gsmBaseline", gsmBaseline);
    if (gsmChangeReason) params.set("gsmChangeReason", gsmChangeReason);
    if (gsmEffectiveDate) params.set("gsmEffectiveDate", gsmEffectiveDate);
    if (artWorkNumber) params.set("artWorkNumber", artWorkNumber);
    if (totalQuantity) params.set("totalQuantity", totalQuantity);
    if (size) params.set("size", size);
    if (rate) params.set("rate", rate);
    if (rateBaseline) params.set("rateBaseline", rateBaseline);
    if (rateChangeReason) params.set("rateChangeReason", rateChangeReason);
    if (rateEffectiveDate) params.set("rateEffectiveDate", rateEffectiveDate);
    if (jobCardNo) params.set("jobCardNo", jobCardNo);

    navigate(`/admin/order-received/create?${params.toString()}`);
  };

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  const location = useLocation();
  const resolveTab = (t) => {
    if (!t) return "pending";
    const lower = String(t).toLowerCase();
    if (lower === "complete" || lower === "completed" || lower === "done" || lower === "sent") return "completed";
    return "pending";
  };

  const masterData = useMasterData();
  const categories = useMemo(
    () => [...(masterData.data.categories || [])].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [masterData.data.categories]
  );
  const paperTypes = useMemo(
    () => [...(masterData.data.paperTypes || [])].sort((a, b) => (a.name || "").localeCompare(b.name || "")),
    [masterData.data.paperTypes]
  );
  const [categoryId, setCategoryId] = useState("");
  const [paperTypeId, setPaperTypeId] = useState("");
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
    preFilters.status = { $ne: 1 };
  } else if (statusTab === "pending") {
    preFilters.status = 1;
    preFilters.orderReceivedStatus = { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] };
  } else if (statusTab === "completed") {
    preFilters.status = 1;
    preFilters.orderReceivedStatus = { $in: ["complete", "completed", "done", "Done", "Complete", "Completed"] };
  }

  // Order IDs whose Job Card has already been converted (jobCardFlag === "done").
  // These orders cannot be edited even in the post-complete window.
  const [convertedOrderIds, setConvertedOrderIds] = useState(new Set());

  useEffect(() => {
    let cancelled = false;
    const fetchConvertedOrderIds = async () => {
      try {
        // jobCardFlag is written as "true" by create-job-card; legacy rows may
        // also be "done" or boolean true — match all three.
        // status=1 (active) prevents soft-deleted Job Sheets with stale
        // jobCardFlag from falsely locking the parent Order Received.
        const jsFilter = encodeURIComponent(
          JSON.stringify({ jobCardFlag: { $in: ["done", "true", "completed", true] } })
        );
        const jsRes = await callApi({
          url: `${serverUrl}/job-sheet-preparation?status=1&limit=10000&filter=${jsFilter}`,
          method: "GET",
          showSuccessToast: false,
          showErrorToast: false,
          needsLoader: false,
        });
        if (cancelled) return;
        const jsData = jsRes?.data?.data?.data || jsRes?.data?.data || [];
        const sobNoSet = new Set();
        (Array.isArray(jsData) ? jsData : []).forEach((js) => {
          (js.artWorkDetails || []).forEach((d) => {
            if (d?.sobNo) sobNoSet.add(d.sobNo);
          });
        });
        if (sobNoSet.size === 0) {
          if (!cancelled) setConvertedOrderIds(new Set());
          return;
        }
        const sobFilter = encodeURIComponent(
          JSON.stringify({ sobNo: { $in: Array.from(sobNoSet) } })
        );
        const sobRes = await callApi({
          url: `${serverUrl}/sales-order-booking?status=1&limit=10000&filter=${sobFilter}`,
          method: "GET",
          showSuccessToast: false,
          showErrorToast: false,
          needsLoader: false,
        });
        if (cancelled) return;
        const sobData = sobRes?.data?.data?.data || sobRes?.data?.data || [];
        const orderIds = new Set();
        (Array.isArray(sobData) ? sobData : []).forEach((s) => {
          const orderId = getId(s?.orderReceivedId);
          if (orderId) orderIds.add(orderId);
        });
        if (!cancelled) setConvertedOrderIds(orderIds);
      } catch {
        if (!cancelled) setConvertedOrderIds(new Set());
      }
    };
    fetchConvertedOrderIds();
    return () => {
      cancelled = true;
    };
   }, [reload, callApi]);
  return (
    <>
      <Helmet>
        <title>Order Received | Parthoffset</title>
      </Helmet>

      <ListingLayout
        columns={[
          { name: "Order No", value: "orderNo" },
          { name: "Date", value: "date", render: (row) => formatDate(row.date) },
          { name: "Client", value: ["client", "clientName"] },
          {
            name: "Product",
            render: (row) => {
              const productNames = (row.products || [])
                .map(p => p.productName)
                .filter(Boolean);
              const text = productNames.length > 0 ? productNames.join(", ") : (row.product?.productName || "-");
              return <TruncatedText text={text} />;
            }
          },
          { name: "PO", value: "poNo" },
          { name: "Category", value: ["category", "name"] },
          { name: "Qty", value: "totalQuantity" },
          {
            name: "Job Type",
            fontSize: "11px",
            render: (row) => {
              const modeName = typeof row.orderMode === "object" ? (row.orderMode?.name || row.orderMode?.mode || "") : "";
              const val = String(row.artWork || modeName || row.jobType || "").toLowerCase();
              const isRepeat = val === "repeat" || val === "repeat job" || val.includes("repeat");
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
            name: "OR Status",
            value: "orderReceivedStatus",
            fontSize: "11px",
            render: (row) => {
              let color = "";
              const s = row.orderReceivedStatus?.toLowerCase();
              switch (s) {
                case "pending": color = "#FFA800"; break;
                case "complete": color = "#1BC5BD"; break;
                case "done": color = "#0073e9"; break;
                default: color = "#6c757d";
              }
              const label = row.orderReceivedStatus
                ? row.orderReceivedStatus.charAt(0).toUpperCase() + row.orderReceivedStatus.slice(1)
                : "-";
              return (
                <span style={{ color, fontSize: "11px", cursor: "pointer", transition: "all 0.2s ease-in-out" }}
                  className="hover:underline hover:opacity-80">
                  {label}
                </span>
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
        url={`${serverUrl}/order-received/?join=client,product,category,products`}
        updateurl={"/order-received/update"}
        createurl={"/order-received/create"}
        deleteurl={`${serverUrl}/order-received`}
        deleteMessage={
          "Deleting this order received will cause errors in the backend. Do you want to proceed ? "
        }
        // order received
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        searchFields={["orderNo", "poNo", "date", "orderReceivedStatus", "client.clientName", "client.clientCode", "product.productName", "products.productName", "category.name"]}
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
              isDisabled={!categoryId && paperTypes.length > 0}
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
          </HStack>
        }
        createPermission={true}
        updatePermission={isSuperAdmin || permission?.includes("orderReceived_update") || permission?.includes("orderreceivedreport_update")}
        deletePermission={true}
        onCreateClick={handleCreateClick}
        showEmpty={false}
        compactActions={true}
        actionMenu={true}
        disableEditCondition={(row) => {
          const s = row.orderReceivedStatus?.toLowerCase();
          if (convertedOrderIds.has(String(row._id))) return true;
          if (s === "done" || s === "completed") return true;
          return false;
        }}
        disableDeleteCondition={(row) => {
          if (isSuperAdmin || isAdmin) return false;
          // Once an order moves past "pending", cancellation is no longer allowed for non-admin users
            const s = row.orderReceivedStatus?.toLowerCase();
          return s === "complete" || s === "done" || s === "completed";
        }}
        ViewComponent={OrderReceivedForm}
        viewPermission={true}
        moduleName="orderReceived"
      />

      {/* Modal 1: Job Type Choice Modal */}
      <Modal isOpen={isJobTypeModalOpen} onClose={() => { setIsJobTypeModalOpen(false); }} isCentered size="md">
        <ModalOverlay bg="blackAlpha.600" backdropFilter="blur(4px)" />
        <ModalContent borderRadius="2xl" p={0} overflow="hidden">
          <ModalHeader px={6} pt={5} pb={1}>
            <Flex align="center" gap={2}>
              <Icon as={BiGitBranch} color="#275B9B" boxSize={5} />
              <Text fontSize="md" fontWeight="700" color="#1a2e4a">Select Job Type</Text>
            </Flex>
          </ModalHeader>
          <ModalCloseButton top={4} right={4} />
          <ModalBody px={6} py={4} pb={6}>
            <Text fontSize="sm" color="gray.500" mb={5}>
              How would you like to proceed with this order booking?
            </Text>
            <HStack spacing={4} align="stretch">
              {/* New Job Card */}
              <Box
                flex={1}
                border="2px solid"
                borderColor="#e2e8f0"
                borderRadius="xl"
                p={5}
                cursor="pointer"
                bg="white"
                transition="all 0.15s ease"
                onClick={() => {
                  setIsJobTypeModalOpen(false);
                  handleSelectJobType("new");
                }}
                _hover={{ borderColor: "#275B9B", bg: "#EBF8FF" }}
                display="flex"
                flexDirection="column"
                alignItems="center"
                textAlign="center"
              >
                <Flex align="center" justify="center" w="48px" h="48px" mb={3} color="#275B9B">
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
                    <polyline points="14 2 14 8 20 8"/>
                    <line x1="12" y1="18" x2="12" y2="12"/>
                    <line x1="9" y1="15" x2="15" y2="15"/>
                  </svg>
                </Flex>
                <Text fontWeight="700" fontSize="sm" color="#1a2e4a" mb={2}>New Job</Text>
                <Text fontSize="xs" color="gray.500" lineHeight="1.6">
                  Create a fresh job — fill in all specifications, sizes, processes from scratch.
                </Text>
              </Box>

              {/* Repeat Job Card */}
              <Box
                flex={1}
                border="2px solid"
                borderColor="#e2e8f0"
                borderRadius="xl"
                p={5}
                cursor="pointer"
                bg="white"
                transition="all 0.15s ease"
                onClick={() => {
                  setIsJobTypeModalOpen(false);
                  handleSelectJobType("repeat");
                }}
                _hover={{ borderColor: "#275B9B", bg: "#EBF8FF" }}
                display="flex"
                flexDirection="column"
                alignItems="center"
                textAlign="center"
              >
                <Flex align="center" justify="center" w="48px" h="48px" mb={3} color="#275B9B">
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="17 1 21 5 17 9"/>
                    <path d="M3 11V9a4 4 0 0 1 4-4h14"/>
                    <polyline points="7 23 3 19 7 15"/>
                    <path d="M21 13v2a4 4 0 0 1-4 4H3"/>
                  </svg>
                </Flex>
                <Text fontWeight="700" fontSize="sm" color="#1a2e4a" mb={2}>Repeat Job</Text>
                <Text fontSize="xs" color="gray.500" lineHeight="1.6">
                  Search the product catalogue and auto-fill all specs from a previously run job.
                </Text>
              </Box>
            </HStack>
          </ModalBody>
        </ModalContent>
      </Modal>

      {/* Modal 2: Repeat Job Setup Modal */}
      <RepeatJobSetupModal
        isOpen={isRepeatSetupModalOpen}
        onClose={() => setIsRepeatSetupModalOpen(false)}
        onProceed={handleRepeatProceed}
      />
    </>
  );
}
