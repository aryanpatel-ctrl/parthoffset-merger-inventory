//OrderReceived.jsx//
// The Orders list in the same layout as Sales Order Booking and Art Work (owner 2026-11-22): search, All Categories,
// All Paper Types, the Pending / Completed tabs, Create; columns Order No, Date, Client, Product, PO, Category, Qty,
// Job Type, OR Status, Status; each row's actions View (the form, read-only, in a popup), Edit and Cancel.
import { useState, useEffect } from "react";
import { HStack, Button, Modal, ModalOverlay, ModalContent, ModalHeader, ModalCloseButton, ModalBody, Text, Box, Flex, Icon } from "@chakra-ui/react";
import { BiGitBranch } from "react-icons/bi";
import { useNavigate, useLocation } from "react-router-dom";
import { useUser } from "../../../../Admin/context/UserContext";
import { useMayEditCompleted } from "../../../../shared/roleRules";
import CategoryPaperTypeFilters from "../../components/CategoryPaperTypeFilters";
import StatusTabs from "../../../../shared/list/StatusTabs";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import OrderReceivedForm from "./OrderReceivedForm";
import RepeatJobSetupModal from "./components/RepeatJobSetupModal";
import { TruncatedText } from "../../../../Admin/components/TableComponent";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";

/** The order's statuses under each tab: Completed also holds the dispatched ("closed") ones */
const PENDING = ["pending"];
const COMPLETED = ["complete", "completed", "done", "Done", "Complete", "Completed", "closed"];
/** The two tabs (the one status tab strip, in the colours of this list's OR Status words) */
const ORDER_TABS = [
  { key: "pending", label: "Pending", color: "#FFA800" },
  { key: "completed", label: "Completed", color: "#1BC5BD" },
];
const REPEAT_FIELDS = ["date", "productId", "categoryId", "clientId", "paperTypeId", "paperTypeLabel", "gsm", "gsmBaseline", "gsmChangeReason", "artWorkNumber", "totalQuantity", "size", "rate", "rateBaseline", "rateChangeReason"];
/** A tab asked by another page (the home page's card, an older link) */
const resolveTab = (t) => {
  const lower = String(t || "").toLowerCase();
  return ["complete", "completed", "done", "sent", "closed", "dispatched"].includes(lower) ? "completed" : "pending";
};

/** Why a row's Edit is greyed (shown on its hover), or false when it may be edited */
const editBlockedReason = (row) => {
  const s = String(row.orderReceivedStatus || "").toLowerCase();
  if (row.status === 3 || s === "cancelled") return "A cancelled order can't be edited";
  if (s === "closed" || s === "done") return "Dispatched: the order can't be edited";
  if (row.jobCardGenerated) return `Order Received cannot be edited after Job Card is generated${row.jobCards?.length ? ` (${row.jobCards.join(", ")})` : ""}`;
  return false;
};

export default function OrderReceived() {
  const { permission, isSuperAdmin } = useUser();
  // Rights, never a role's name (owner 2026-11-21): cancel is the delete right; a completed order's, completedOrder_edit too
  const mayCancel = Boolean(isSuperAdmin || permission?.includes("orderreceivedreport_delete") || permission?.includes("orderReceived_delete"));
  const mayCancelCompleted = useMayEditCompleted("order");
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

  const [categoryId, setCategoryId] = useState("");
  const [paperTypeId, setPaperTypeId] = useState("");
  const [statusTab, setStatusTab] = useState(resolveTab(new URLSearchParams(location.search).get("tab") || location.state?.activeTab));

  useEffect(() => {
    if (location.state?.activeTab) setStatusTab(resolveTab(location.state.activeTab));
  }, [location.state?.activeTab]);

  const preFilters = { status: 1, orderReceivedStatus: { $in: statusTab === "completed" ? COMPLETED : PENDING } };
  if (categoryId) preFilters.category = categoryId;
  if (paperTypeId) preFilters.paperType = paperTypeId;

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
        url="/order-received/?join=client,product,category,products"
        updateurl={"/order-received/update"}
        createurl={"/order-received/create"}
        deleteurl="/order-received"
        deleteMessage={"Cancel this order? Its SOB and ArtWork are cancelled with it. It is refused while a Job Sheet or Job Card made from it is open."}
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
            <CategoryPaperTypeFilters
              categoryId={categoryId}
              paperTypeId={paperTypeId}
              onChange={(next) => { setCategoryId(next.categoryId); setPaperTypeId(next.paperTypeId); }}
            />
            <StatusTabs label="Order Received status" value={statusTab} onChange={setStatusTab} flexWrap="nowrap" tabs={ORDER_TABS} />
          </HStack>
        }
        createPermission={isSuperAdmin || permission?.includes("orderReceived_create") || permission?.includes("orderreceivedreport_create")}
        updatePermission={isSuperAdmin || permission?.includes("orderReceived_update") || permission?.includes("orderreceivedreport_update")}
        deletePermission={mayCancel}
        onCreateClick={() => setIsJobTypeModalOpen(true)}
        showEmpty={false}
        compactActions={true}
        actionMenu={true}
        // As TEAM's: a pending order is edited, a complete one too (the form's limited edit: quantity, batches, notes, artwork
        // number, ETC) until a Job Card is made for it; the reason it is not shows on the Edit button's hover
        disableEditCondition={editBlockedReason}
        disableDeleteCondition={(row) => {
          if (mayCancelCompleted) return false;
          // Once an order moves past "pending", cancelling needs the right to change a completed order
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
