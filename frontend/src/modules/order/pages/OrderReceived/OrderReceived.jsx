//OrderReceived.jsx//
// The Orders list in the same layout as Sales Order Booking and Art Work (owner 2026-11-22): search, All Categories,
// All Paper Types, the Pending / Completed tabs, Create; columns Order No, Date, Client, Product, PO, Category, Qty,
// Job Type, OR Status, Status; each row's actions View (the form, read-only, in a popup), Edit and Cancel.
import { useState, useEffect, useMemo } from "react";
import { HStack, Select, Button, Modal, ModalOverlay, ModalContent, ModalHeader, ModalCloseButton, ModalBody, Text, Box, Flex, Icon } from "@chakra-ui/react";
import { BiGitBranch } from "react-icons/bi";
import { useNavigate, useLocation } from "react-router-dom";
import { useUser } from "../../../../Admin/context/UserContext";
import { useMasterData } from "../../../../Admin/context/MasterDataContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import OrderReceivedForm from "./OrderReceivedForm";
import RepeatJobSetupModal from "./components/RepeatJobSetupModal";
import { TruncatedText } from "../../../../Admin/components/TableComponent";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";

const serverUrl = import.meta.env.VITE_SERVER_URL;

/** The order's statuses under each tab: Completed also holds the dispatched ("closed") ones */
const PENDING = ["pending"];
const COMPLETED = ["complete", "completed", "done", "Done", "Complete", "Completed", "closed"];
const REPEAT_FIELDS = ["date", "productId", "categoryId", "clientId", "paperTypeId", "paperTypeLabel", "gsm", "gsmBaseline", "gsmChangeReason", "gsmEffectiveDate", "artWorkNumber", "totalQuantity", "size", "rate", "rateBaseline", "rateChangeReason", "rateEffectiveDate", "jobCardNo"];
/** A tab asked by another page (the home page's card, an older link) */
const resolveTab = (t) => {
  const lower = String(t || "").toLowerCase();
  return ["complete", "completed", "done", "sent", "closed", "dispatched"].includes(lower) ? "completed" : "pending";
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
  const navigate = useNavigate();
  const location = useLocation();

  const [isJobTypeModalOpen, setIsJobTypeModalOpen] = useState(false);
  const [isRepeatSetupModalOpen, setIsRepeatSetupModalOpen] = useState(false);

  const handleSelectJobType = (type) => {
    setIsJobTypeModalOpen(false);
    if (type === "new") navigate("/admin/order-received/create?jobType=new");
    else if (type === "repeat") setIsRepeatSetupModalOpen(true);
  };

  // A repeat: the setup modal picks the earlier job, the form opens filled from it
  const handleRepeatProceed = (setup) => {
    const params = new URLSearchParams({ jobType: "repeat" });
    for (const k of REPEAT_FIELDS) if (setup?.[k] !== undefined && setup?.[k] !== null && setup?.[k] !== "") params.set(k, setup[k]);
    navigate(`/admin/order-received/create?${params.toString()}`);
  };

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);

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
  const [statusTab, setStatusTab] = useState(resolveTab(new URLSearchParams(location.search).get("tab") || location.state?.activeTab));

  useEffect(() => {
    if (location.state?.activeTab) setStatusTab(resolveTab(location.state.activeTab));
  }, [location.state?.activeTab]);

  const preFilters = { status: 1, orderReceivedStatus: { $in: statusTab === "completed" ? COMPLETED : PENDING } };
  if (categoryId) preFilters.category = categoryId;
  if (paperTypeId) preFilters.paperType = paperTypeId;

  const tabButton = (key, label, color) => (
    <Button
      size="xs"
      variant="ghost"
      borderRadius="sm"
      bg={statusTab === key ? "white" : "transparent"}
      color={statusTab === key ? color : "gray.600"}
      boxShadow={statusTab === key ? "xs" : "none"}
      onClick={() => setStatusTab(key)}
      _hover={{ bg: statusTab === key ? "white" : "gray.100" }}
      fontWeight="700"
      px={2.5}
      h="22px"
      fontSize="11px"
    >
      {label}
    </Button>
  );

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
              const names = (row.products || []).map((p) => p.productName).filter(Boolean);
              return <TruncatedText text={names.length > 0 ? names.join(", ") : (row.product?.productName || "-")} />;
            },
          },
          { name: "PO", value: "poNo" },
          { name: "Category", value: ["category", "name"] },
          { name: "Qty", value: "totalQuantity" },
          {
            name: "Job Type",
            fontSize: "11px",
            render: (row) => {
              const repeat = String(row.artWork || "").toLowerCase().includes("repeat");
              return <span style={{ color: repeat ? "#0073e9" : "#1BC5BD", fontSize: "11px", fontWeight: 500 }}>{repeat ? "Repeat Job" : "New Job"}</span>;
            },
          },
          {
            name: "OR Status",
            value: "orderReceivedStatus",
            fontSize: "11px",
            render: (row) => {
              const s = String(row.orderReceivedStatus || "").toLowerCase();
              const [label, color] = s === "pending" ? ["Pending", "#FFA800"] : s === "complete" || s === "completed" ? ["Complete", "#1BC5BD"] : s === "closed" || s === "done" ? ["Dispatched", "#0073e9"] : [row.orderReceivedStatus || "-", "#6c757d"];
              return <span style={{ color, fontSize: "11px" }}>{label}</span>;
            },
          },
          {
            name: "Status",
            render: (row) => {
              const v = row.status;
              const color = v === 0 ? "#275B9B" : v === 1 ? "#1BC5BD" : "red";
              const label = v === 0 ? "Inactive" : v === 1 ? "Active" : v === 3 ? "Cancelled" : "Deleted";
              return <span style={{ color, fontSize: "12px", fontWeight: 500 }}>{label}</span>;
            },
          },
        ]}
        url={`${serverUrl}/order-received/?join=client,product,category,products`}
        updateurl={"/order-received/update"}
        createurl={"/order-received/create"}
        deleteurl={`${serverUrl}/order-received`}
        deleteMessage={"Deleting this order received will cause errors in the backend. Do you want to proceed ? "}
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        setQuery={setQuery}
        searchFields={["orderNo", "poNo", "date", "orderReceivedStatus", "client.clientName", "client.clientCode", "product.productName", "products.productName", "category.name"]}
        filters={filters}
        setFilters={setFilters}
        preFilters={preFilters}
        status="all"
        extraButtons={
          <HStack spacing={2} w="auto">
            <Select
              size="xs"
              fontSize="xs"
              w={{ base: "120px", lg: "150px" }}
              placeholder="All Categories"
              aria-label="Category"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPaperTypeId(""); // a new category: its own paper types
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
              aria-label="Paper type"
              value={paperTypeId}
              onChange={(e) => setPaperTypeId(e.target.value)}
              bg="white"
              borderRadius="md"
              borderColor="#4C585B"
              isDisabled={!categoryId && paperTypes.length > 0}
            >
              {paperTypes
                .filter((p) => {
                  if (!categoryId) return true;
                  const cat = categories.find((c) => c._id === categoryId);
                  if (!cat) return true;
                  const allowed = (cat.allowedPaperTypes || []).map((id) => (typeof id === "object" ? String(id._id || id) : String(id)));
                  return allowed.length === 0 || allowed.includes(String(p._id));
                })
                .map((p) => <option key={p._id} value={p._id}>{p.name}</option>)}
            </Select>
            <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B">
              {tabButton("pending", "Pending", "#FFA800")}
              {tabButton("completed", "Completed", "#1BC5BD")}
            </HStack>
          </HStack>
        }
        createPermission={isSuperAdmin || permission?.includes("orderReceived_create") || permission?.includes("orderreceivedreport_create")}
        updatePermission={isSuperAdmin || permission?.includes("orderReceived_update") || permission?.includes("orderreceivedreport_update")}
        deletePermission={true}
        onCreateClick={() => setIsJobTypeModalOpen(true)}
        showEmpty={false}
        compactActions={true}
        actionMenu={true}
        // Only a pending order can be edited; a cancelled one nothing. After pending the server holds it.
        disableEditCondition={(row) => row.status === 3 || String(row.orderReceivedStatus || "").toLowerCase() !== "pending"}
        disableDeleteCondition={(row) => {
          if (isSuperAdmin || isAdmin) return false;
          // Once an order moves past "pending", cancelling is for admins only
          return String(row.orderReceivedStatus || "").toLowerCase() !== "pending";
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
