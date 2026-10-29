import { useState, useEffect, useMemo, useCallback } from "react";
import { HStack, Select, Button, IconButton, Tooltip, Modal, ModalOverlay, ModalContent, ModalHeader, ModalCloseButton, ModalBody, Text } from "@chakra-ui/react";
import { BiRevision, BiPlus } from "react-icons/bi";
import { useUser } from "../../../../Admin/context/UserContext";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { Helmet } from "react-helmet";
import SalesOrderBookingUpdateForm from "./SalesOrderBookingUpdateForm";
import UpdateQuantityModal from "./components/UpdateQuantityModal";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";
import { capitalizeStatus } from "../../../../utils";
const serverUrl = import.meta.env.VITE_SERVER_URL;

export default function SalesOrderBooking() {
  const { permission, isSuperAdmin, user } = useUser();

  const isAdminOrSuperAdmin = useMemo(() => {
    if (isSuperAdmin) return true;
    return user?.roles?.some(role => {
      const name = typeof role === "object" ? role?.roleName : role;
      return name && (name.toLowerCase().includes("admin") || name.toLowerCase().includes("super admin"));
    });
  }, [user, isSuperAdmin]);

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

  const [categories, setCategories] = useState([]);
  const [paperTypes, setPaperTypes] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const [paperTypeId, setPaperTypeId] = useState("");
  const [statusTab, setStatusTab] = useState("pending");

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

  useEffect(() => {
    const fetchCategoriesAndPaperTypes = async () => {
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
        console.error("Failed to fetch dropdown data", err);
      }
    };
    fetchCategoriesAndPaperTypes();
  }, [reload]);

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
        url={`${serverUrl}/sales-order-booking/?join=client,product,category`}
        updateurl={"/sales-order-booking/update"}
        createurl={"/sales-order-booking/create"}
        deleteurl={`${serverUrl}/sales-order-booking`}
        deleteMessage={
          "Deleting this Sales Order Booking will cause errors in the backend. Do you want to proceed ? "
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
        createPermission={false}
        updatePermission={permission?.includes("salesOrderBooking_update")}
        deletePermission={permission?.includes("salesOrderBooking_delete")}
        viewPermission={true}
        ViewComponent={SalesOrderBookingUpdateForm}
        showEmpty={false}
        moduleName="salesOrderBooking"
      />
    </>
  );
}
