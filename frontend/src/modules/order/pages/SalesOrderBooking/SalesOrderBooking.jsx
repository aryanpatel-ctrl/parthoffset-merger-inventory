import { useState, useCallback } from "react";
import { useMayEditCompleted } from "../../../../shared/roleRules";
import CategoryPaperTypeFilters from "../../components/CategoryPaperTypeFilters";
import { HStack, Button, IconButton, Tooltip, Modal, ModalOverlay, ModalContent, ModalHeader, ModalCloseButton, ModalBody, Text } from "@chakra-ui/react";
import { BiRevision, BiPlus, BiFile } from "react-icons/bi";
import SobReportModal from "./components/SobReportModal";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import SalesOrderBookingUpdateForm from "./SalesOrderBookingUpdateForm";
import UpdateQuantityModal from "./components/UpdateQuantityModal";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";
import { capitalizeStatus } from "../../../../utils";

export default function SalesOrderBooking() {
  const { permission } = useUser();

  // Owner 2026-11-21: a completed document is changed by who holds completedOrder_edit (never a role's name)
  const isAdminOrSuperAdmin = useMayEditCompleted("order");

  const disableEditCondition = useCallback((row) => {
    const isComplete = ["complete", "done", "Done", "Complete"].includes(row?.salesOrderBookingStatus);
    if (isComplete && !isAdminOrSuperAdmin) {
      return true;
    }
    return false;
  }, [isAdminOrSuperAdmin]);

  const [selectedRows, setSelectedRows] = useState([]);
  const [reload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([
    { columnName: "", searchType: "", searchValue: "" },
  ]);

  // The Category and Paper Type filters (CategoryPaperTypeFilters: the app's master data, as the Order list)
  const [categoryId, setCategoryId] = useState("");
  const [paperTypeId, setPaperTypeId] = useState("");
  const [statusTab, setStatusTab] = useState("pending");
  // The SOB Report (TEAM 2026-12-14): a completed SOB's one-page report, its PDF downloadable
  const [reportSobRow, setReportSobRow] = useState(null);

  const preFilters = {};
  if (categoryId) preFilters.category = categoryId;
  if (paperTypeId) preFilters.paperType = paperTypeId;

  if (statusTab === "deleted") {
    preFilters.status = 2;
  } else if (statusTab === "pending") {
    preFilters.status = 1;
    preFilters.salesOrderBookingStatus = { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] };
  } else if (statusTab === "completed") {
    preFilters.status = 1;
    preFilters.salesOrderBookingStatus = { $in: ["complete", "completed", "done", "Done", "Complete", "Completed"] };
  }

  return (
    <>
      <Helmet>
        <title>Sales Order Booking | Parthoffset</title>
      </Helmet>

      <ListingLayout
        columns={[
          { name: "SOB No", value: "sobNo" },
          { name: "Order No", value: "orderNo" },
          { name: "Date", value: "date", render: (row) => formatDate(row.date) },
          { name: "Client", value: ["client", "clientName"] },
          { name: "Product", value: ["product", "productName"] },
          { name: "Category", value: ["category", "name"] },
          { name: "Quantity", value: "totalQuantity" },
          {
            name: "Job Type",
            fontSize: "11px",
            render: (row) => {
              const val = String(row.artWork || row.jobType || "").toLowerCase();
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

          //  Added color logic for status
          {
            name: "SOB Status",
            value: "salesOrderBookingStatus",
            render: (row) => {
              let color = "";
              switch (row.salesOrderBookingStatus?.toLowerCase()) {
                case "pending":
                  color = "#FFA800";
                  break;
                case "complete":
                  color = "#1BC5BD";
                  break;
                case "done":
                  color = "#0073e9";
                  break;
                default:
                  color = "#6c757d";
              }

              return (
                <span
                  style={{
                    color,
                    cursor: "pointer",
                    transition: "all 0.2s ease-in-out",
                  }}
                  className="hover:underline hover:opacity-80"
                >
                   {capitalizeStatus(row.salesOrderBookingStatus)}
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
        url="/sales-order-booking/?join=client,product,category"
        updateurl={"/sales-order-booking/update"}
        createurl={"/sales-order-booking/create"}
        deleteurl="/sales-order-booking"
        deleteMessage={
          "Cancel this SOB? Its ArtWork is cancelled with it. It is refused while a Job Sheet or Work Order made from it is open."
        }
        selectedRows={selectedRows}
        setSelectedRows={setSelectedRows}
        reload={reload}
        query={query}
        searchFields={["sobNo", "orderNo", "poNo", "date", "salesOrderBookingStatus", "client.clientName", "product.productName", "category.name"]}
        setQuery={setQuery}
        filters={filters}
        setFilters={setFilters}
        preFilters={preFilters}
        disableEditCondition={disableEditCondition}
        extraActionsInMenu={true}
        renderExtraActions={
          statusTab === "completed"
            ? (row) => (
                <Tooltip label="Report" placement="top" hasArrow>
                  <IconButton
                    aria-label="Report"
                    data-testid="sob-report"
                    icon={<BiFile size={16} />}
                    size="xs"
                    variant="ghost"
                    color="#0073e9"
                    _hover={{ bg: "blue.50" }}
                    onClick={() => setReportSobRow(row)}
                  />
                </Tooltip>
              )
            : null
        }
        status={statusTab === "deleted" ? "deleted" : "all"}
        extraButtons={
          <HStack spacing={2} w="auto">
            <CategoryPaperTypeFilters
              categoryId={categoryId}
              paperTypeId={paperTypeId}
              onChange={(next) => { setCategoryId(next.categoryId); setPaperTypeId(next.paperTypeId); }}
            />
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
        createPermission={false}
        updatePermission={permission?.includes("salesOrderBooking_update")}
        deletePermission={permission?.includes("salesOrderBooking_delete")}
        viewPermission={true}
        ViewComponent={SalesOrderBookingUpdateForm}
        showEmpty={false}
        moduleName="salesOrderBooking"
      />

      <SobReportModal
        isOpen={Boolean(reportSobRow)}
        onClose={() => setReportSobRow(null)}
        sobRow={reportSobRow}
      />
    </>
  );
}
