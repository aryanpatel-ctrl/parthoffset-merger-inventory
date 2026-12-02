import React, { useState, useEffect } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { Helmet } from "react-helmet";
import ListingLayout from "../../../../Admin/layouts/ListingLayout";
import { useUser } from "../../../../Admin/context/UserContext";
import { Box, HStack, VStack, Button, Text, Tag, Flex } from "@chakra-ui/react";
import { formatDateForDisplay as formatDate } from "../../../../utils/dateHelpers";
// Cross-module imports
import OrderReceivedForm from "../../../order/pages/OrderReceived/OrderReceivedForm";
import SalesOrderBookingUpdateForm from "../../../order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm";
import ArtWorkUpdateForm from "../../../production/pages/ArtWork/ArtWorkUpdateForm";
import JobSheetPreparationUpdateForm from "../../../production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm";
import JobCardForm from "../../../process_approval/pages/JobCardGenerateForm";
import FoilsForm from "../../../process_approval/pages/FoilsUpdateForm";
import EmbossUpdateForm from "../../../process_approval/pages/EmbossUpdateForm";
import DieDrawingForm from "../../../process_approval/pages/DieDrawingUpdateForm";
import PrintingPlateForm from "../../../process_approval/pages/PrintingPlateUpdateForm";
import CoatingPlateForm from "../../../process_approval/pages/CoatingPlateUpdateForm";
import { artworkRow, rowsUrl, sheetReportRow } from "../../../production/pages/listRows";

export default function PendingListing() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { type } = useParams();
  const navigate = useNavigate();
  const { permission } = useUser();
  const [viewType, setViewType] = useState(searchParams.get("view") || "pending");
  const [selectedRows, setSelectedRows] = useState([]);
  const [reload, setReload] = useState(0);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState([{ columnName: "", searchType: "", searchValue: "" }]);

  // Clear stale sessionStorage status when entering this page
  useEffect(() => {
    sessionStorage.removeItem("status");
    sessionStorage.removeItem("page");
  }, [type]);

  // Sync viewType to URL and handle type changes
  useEffect(() => {
    const urlView = searchParams.get("view");
    if (urlView && urlView !== viewType) {
      setViewType(urlView);
    }
    setReload(prev => prev + 1);
  }, [type, searchParams, viewType]);

  const handleViewChange = (newView) => {
    setViewType(newView);
    setSearchParams({ view: newView });
  };

  const configMap = {
    "order-received": {
      title: "Order Received",
      statusField: "orderReceivedStatus",
      url: `/order-received/?join=client,product,category,products`,
      updateurl: "/order-received/update",
      createurl: "/order-received/create",
      deleteurl: `/order-received`,
      moduleName: "orderReceived",
      ViewComponent: OrderReceivedForm,
      searchFields: ["orderNo", "poNo", "date", "orderReceivedStatus", "client.clientName", "product.productName", "category.name"],
      columns: [
        { name: "Order No", value: "orderNo", width: "75px" },
        { name: "Date", value: "date", width: "90px", render: (row) => formatDate(row.date) },
        { name: "Client", value: ["client", "clientName"], maxWords: 2, multiLine: true, width: "100px" },
        {
          name: "Product", width: "120px", render: (row) => {
            const productNames = (row.products || [])
              .map(p => p.productName)
              .filter(Boolean);
            return productNames.length > 0 ? productNames.join(", ") : (row.product?.productName || "-");
          }
        },
        { name: "PO", value: "poNo", width: "90px" },
        { name: "Category", value: ["category", "name"], width: "80px" },
        { name: "Qty", value: "totalQuantity", width: "60px" },
        {
          name: "OR Status",
          value: "orderReceivedStatus",
          width: "70px",
          render: (row) => {
            const s = (row.orderReceivedStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" || s === "done" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.orderReceivedStatus || "pending"}</span>;
          }
        }
      ]
    },
    "sales-order-booking": {
      title: "Sales Order Booking",
      statusField: "salesOrderBookingStatus",
      url: `/sales-order-booking/?join=client,product,category`,
      updateurl: "/sales-order-booking/update",
      createurl: "/sales-order-booking/create",
      deleteurl: `/sales-order-booking`,
      moduleName: "salesOrderBooking",
      ViewComponent: SalesOrderBookingUpdateForm,
      searchFields: ["sobNo", "orderNo", "poNo", "date", "salesOrderBookingStatus", "client.clientName", "product.productName", "category.name"],
      columns: [
        { name: "SOB No", value: "sobNo" },
        { name: "Order No", value: "orderNo" },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Client", value: ["client", "clientName"] },
        { name: "Product", value: ["product", "productName"] },
        { name: "Category", value: ["category", "name"] },
        { name: "Quantity", value: "totalQuantity" },
        {
          name: "SOB Status",
          value: "salesOrderBookingStatus",
          render: (row) => {
            const s = (row.salesOrderBookingStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" || s === "done" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.salesOrderBookingStatus || "pending"}</span>;
          }
        }
      ]
    },
    "art-work": {
      title: "Art Work",
      statusField: "artWorkStatus",
      url: `/art-work`,
      // Slim list rows (GET /art-work/rows), the views as their statuses
      listUrl: rowsUrl("/art-work/rows"),
      listRow: artworkRow,
      viewStatus: { pending: "pending,approval_pending,correction_required,rejected", approval: "approval_pending,correction_required", completed: "approved" },
      updateurl: "/art-work/update",
      createurl: "/art-work/create",
      deleteurl: `/art-work`,
      moduleName: "artWork",
      ViewComponent: ArtWorkUpdateForm,
      searchFields: ["artWorkNumber", "salesOrderBookingId.artWorkNumber", "sobNo", "date", "artWorkStatus", "client.clientName", "product.productName", "category.name"],
      columns: [
        { name: "Art Work No", render: (row) => row.artWorkNumber || "-" },
        { name: "Sob No", value: "sobNo" },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Client", value: ["client", "clientName"] },
        { name: "Product", value: ["product", "productName"] },
        { name: "Category", value: ["category", "name"] },
        { name: "Quantity", value: "totalQuantity" },
        {
          name: "Art Work Status",
          value: "artWorkStatus",
          render: (row) => {
            const s = (row.artWorkStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" || s === "done" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.artWorkStatus || "pending"}</span>;
          }
        },
        {
          name: "Approval Status",
          render: (row) => {
            const isFinal = row.correctionInformation?.markAsFinalRevision;
            const isPending =
              row.sendForApproval?.status === "yes" ||
              row.correctionInformation?.correctionRequire === "yes";

            let content = "-";
            if (isFinal) {
              content = (
                <Tag size="sm" variant="solid" bg="#1BC5BD" color="white">
                  Approved
                </Tag>
              );
            } else if (isPending) {
              content = (
                <Tag size="sm" variant="solid" bg="#FFA800" color="white">
                  Approval Pending
                </Tag>
              );
            }

            return (
              <Flex justify="flex-start" align="center" w="100%">
                {content}
              </Flex>
            );
          },
        }
      ]
    },
    "job-sheet-preparation": {
      title: "Job Sheet Preparation",
      statusField: "jobSheetStatus",
      url: `/job-sheet-preparation`,
      // Slim list rows (GET /job-sheet-preparation/rows), the views as their statuses
      listUrl: rowsUrl("/job-sheet-preparation/rows"),
      listRow: sheetReportRow,
      viewStatus: { pending: "pending", completed: "complete" },
      updateurl: "/job-sheet-preparation/update",
      createurl: "/job-sheet-preparation/create",
      deleteurl: `/job-sheet-preparation`,
      moduleName: "jobSheetPreparation",
      ViewComponent: JobSheetPreparationUpdateForm,
      searchFields: ["artWorkDetails.artWorkNumber", "artWorkDetails.artWorkNo", "artWorkDetails.sobNo", "artWorkDetails.poNo", "jobCardNo"],
      columns: [
        { name: "Job Card No", value: "jobCardNo" },
        {
          name: "Sob Id",
          value: (row) => {
            const details = row.artWorkDetails || [];
            return [...new Set(details.map((d) => d.sobNo).filter(Boolean))].join(", ") || "-";
          },
        },
        {
          name: "Job Sheet Status",
          value: "jobSheetStatus",
          render: (row) => {
            const s = (row.jobSheetStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.jobSheetStatus || "pending"}</span>;
          }
        }
      ]
    },
    "job-card-generate": {
      title: "Job Card Generation",
      statusField: "jobCardStatus",
      url: `/job-card-generate?join=jobCardNo,category,paperType`,
      updateurl: "/manufacturing/production-planning/edit",
      createurl: "/job-card-generate/create",
      deleteurl: `/job-card-generate`,
      moduleName: "jobCardGenerate",
      ViewComponent: JobCardForm,
      searchFields: ["jobCardNo.jobCardNo", "category.name", "paperType.name", "jobCardStatus"],
      columns: [
        { name: "Jobcard Number", value: ["jobCardNo", "jobCardNo"], width: "220px" },
        { name: "Category", value: ["category", "name"], width: "180px" },
        { name: "Paper Type", value: ["paperType", "name"], width: "220px" },
        { name: "Date", value: "date", width: "140px", render: (row) => formatDate(row.date) },
        {
          name: "Job Card Status",
          value: "jobCardStatus",
          render: (row) => {
            const s = (row.jobCardStatus || "open").toLowerCase();
            const color = s === "complete" ? "#1BC5BD" : "#FFA800";
            return <span style={{ color, fontSize: "11px", fontWeight: "bold", textTransform: "capitalize" }}>{s.replace(/_/g, " ")}</span>;
          }
        }
      ]
    },
    "foils": {
      title: "Foils",
      statusField: "foilsStatus",
      url: `/foils?join=productId,artWorkId,jobCardNo`,
      updateurl: "/foils/update",
      createurl: "/foils/create",
      deleteurl: `/foils`,
      moduleName: "foils",
      ViewComponent: FoilsForm,
      searchFields: ["jobCardNo.jobCardNo", "artWorkId.artWorkNumber", "artWorkId.artWorkNo", "artWorkId.sobNo", "artWorkId.poNo", "productId.productName", "foilsStatus"],
      columns: [
        { name: "Art Work No", render: (row) => row.artWorkId?.artWorkNumber || "-" },
        { name: "Job Card No", value: ["jobCardNo", "jobCardNo"] },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Product", value: ["productId", "productName"] },
        {
          name: "Foils Status",
          value: "foilsStatus",
          render: (row) => {
            const s = (row.foilsStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.foilsStatus || "pending"}</span>;
          }
        }
      ]
    },
    "emboss": {
      title: "Emboss",
      statusField: "embossStatus",
      url: `/emboss?join=productId,artWorkId,jobCardNo`,
      updateurl: "/emboss/update",
      createurl: "/emboss/create",
      deleteurl: `/emboss`,
      moduleName: "emboss",
      ViewComponent: EmbossUpdateForm,
      searchFields: ["jobCardNo.jobCardNo", "artWorkId.artWorkNumber", "artWorkId.artWorkNo", "artWorkId.sobNo", "artWorkId.poNo", "productId.productName", "embossStatus"],
      columns: [
        { name: "Art Work No", render: (row) => row.artWorkId?.artWorkNumber || "-" },
        { name: "Job Card No", value: ["jobCardNo", "jobCardNo"] },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Product", value: ["productId", "productName"] },
        {
          name: "Emboss Status",
          value: "embossStatus",
          render: (row) => {
            const s = (row.embossStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.embossStatus || "pending"}</span>;
          }
        }
      ]
    },
    "die-drawing": {
      title: "Die Drawing",
      statusField: "dieDrawingStatus",
      url: `/die-drawing?join=jobCardNo`,
      updateurl: "/die-drawing/update",
      createurl: "/die-drawing/create",
      deleteurl: `/die-drawing`,
      moduleName: "dieDrawing",
      ViewComponent: DieDrawingForm,
      searchFields: ["jobCardNo.jobCardNo", "dieDrawingStatus"],
      columns: [
        { name: "Job Card No", value: ["jobCardNo", "jobCardNo"] },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Reference", value: "reference" },
        {
          name: "Die Drawing Status",
          value: "dieDrawingStatus",
          render: (row) => {
            const s = (row.dieDrawingStatus || "pending").toLowerCase();
            const color = s === "pending" ? "#FFA800" : (s === "complete" ? "#1BC5BD" : "#6c757d");
            return <span style={{ color, fontSize: "11px", fontWeight: "bold" }}>{row.dieDrawingStatus || "pending"}</span>;
          }
        }
      ]
    },
    "printing-plate": {
      title: "Printing Plate",
      statusField: "printingPlateStatus",
      url: `/printing-plate?join=jobCardNo,salesOrderBookingId`,
      updateurl: "/printing-plate/update",
      createurl: "/printing-plate/create",
      deleteurl: `/printing-plate`,
      moduleName: "printingPlate",
      ViewComponent: PrintingPlateForm,
      searchFields: ["jobCardNo.jobCardNo", "salesOrderBookingId.sobNo", "printingPlateStatus"],
      columns: [
        { name: "Job Card No", value: ["jobCardNo", "jobCardNo"] },
        { name: "SOB No", value: ["salesOrderBookingId", "sobNo"] },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Plate Type", value: "plateType" },
        {
          name: "Plate Status",
          value: "printingPlateStatus",
          render: (row) => {
            const rawStatus = (row.printingPlateStatus || "pending").toString();
            if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
              return <span style={{ color: "#1BC5BD", fontSize: "11px", fontWeight: "bold" }}>Complete</span>;
            }
            const sentLogsCount = (row.plateLogs || []).filter(log => log.action && log.action.includes("Sent to Vendor")).length;
            if (sentLogsCount === 0) {
              return <span style={{ color: "#FFA800", fontSize: "11px", fontWeight: "bold" }}>Pending</span>;
            }
            const sentBadges = Array.from({ length: sentLogsCount }, (_, i) => `Sent ${i + 1}`);
            return (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" }}>
                {sentBadges.map((label) => (
                  <span key={label} style={{ color: "#38A169", fontSize: "11px", fontWeight: "bold", backgroundColor: "#E6FFFA", padding: "1px 6px", borderRadius: "4px" }}>
                    {label}
                  </span>
                ))}
              </div>
            );
          }
        }
      ]
    },
    "coating-plate": {
      title: "Coating Plate",
      statusField: "coatingPlateStatus",
      url: `/coating-plate?join=jobCardNo`,
      updateurl: "/coating-plate/update",
      createurl: "/coating-plate/create",
      deleteurl: `/coating-plate`,
      moduleName: "coatingPlate",
      ViewComponent: CoatingPlateForm,
      searchFields: ["jobCardNo.jobCardNo", "coatingPlateStatus"],
      columns: [
        { name: "Job Card No", value: ["jobCardNo", "jobCardNo"] },
        { name: "Date", value: "date", render: (row) => formatDate(row.date) },
        { name: "Machine", value: "coatingPlateMachine" },
        {
          name: "Coating Status",
          value: "coatingPlateStatus",
          render: (row) => {
            const rawStatus = (row.coatingPlateStatus || "pending").toString();
            if (rawStatus.toLowerCase() === "complete" || rawStatus.toLowerCase() === "done") {
              return <span style={{ color: "#1BC5BD", fontSize: "11px", fontWeight: "bold" }}>Complete</span>;
            }
            const sentLogsCount = (row.plateLogs || []).filter(log => log.action && log.action.includes("Sent to Vendor")).length;
            if (sentLogsCount === 0) {
              return <span style={{ color: "#FFA800", fontSize: "11px", fontWeight: "bold" }}>Pending</span>;
            }
            const sentBadges = Array.from({ length: sentLogsCount }, (_, i) => `Sent ${i + 1}`);
            return (
              <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" }}>
                {sentBadges.map((label) => (
                  <span key={label} style={{ color: "#38A169", fontSize: "11px", fontWeight: "bold", backgroundColor: "#E6FFFA", padding: "1px 6px", borderRadius: "4px" }}>
                    {label}
                  </span>
                ))}
              </div>
            );
          }
        }
      ]
    }
  };

  const currentConfig = configMap[type];

  if (!currentConfig) {
    return <Box p={4} textAlign="center">Page Not Found</Box>;
  }

  // Pre-filter based on viewType
  let preFilters = {};

  if (currentConfig.viewStatus) {
    preFilters = { status: currentConfig.viewStatus[viewType] || currentConfig.viewStatus.pending };
  } else if (type === "art-work" && viewType === "approval") {
    preFilters = {
      status: 1,
      $or: [
        { "sendForApproval.status": "yes" },
        { "correctionInformation.correctionRequire": "yes" }
      ],
      "correctionInformation.markAsFinalRevision": { $ne: true }
    };
  } else if (viewType === "pending") {
    preFilters = {
      status: 1,
      [currentConfig.statusField]: { $nin: ["complete", "completed", "done", "Done", "Complete", "Completed"] }
    };
  } else if (viewType === "completed") {
    preFilters = {
      status: 1,
      [currentConfig.statusField]: { $in: ["complete", "completed", "done", "Done", "Complete", "Completed"] }
    };
  }

  const ExtraControlButtons = (
    <HStack spacing={0} bg="gray.50" p="2px" borderRadius="md" border="1px solid" borderColor="#4C585B">
      <Button
        size="xs"
        variant="ghost"
        borderRadius="sm"
        bg={viewType === "pending" ? "white" : "transparent"}
        color={viewType === "pending" ? "#FFA800" : "gray.600"}
        boxShadow={viewType === "pending" ? "xs" : "none"}
        onClick={() => handleViewChange("pending")}
        _hover={{ bg: viewType === "pending" ? "white" : "gray.100" }}
        fontWeight="700"
        px={2.5}
        h="22px"
        fontSize="11px"
      >
        Pending
      </Button>

      {type === "art-work" && (
        <Button
          size="xs"
          variant="ghost"
          borderRadius="sm"
          bg={viewType === "approval" ? "white" : "transparent"}
          color={viewType === "approval" ? "#38B2AC" : "gray.600"}
          boxShadow={viewType === "approval" ? "xs" : "none"}
          onClick={() => handleViewChange("approval")}
          _hover={{ bg: viewType === "approval" ? "white" : "gray.100" }}
          fontWeight="700"
          px={2.5}
          h="22px"
          fontSize="11px"
        >
          Approval Pending
        </Button>
      )}

      <Button
        size="xs"
        variant="ghost"
        borderRadius="sm"
        bg={viewType === "completed" ? "white" : "transparent"}
        color={viewType === "completed" ? "#1BC5BD" : "gray.600"}
        boxShadow={viewType === "completed" ? "xs" : "none"}
        onClick={() => handleViewChange("completed")}
        _hover={{ bg: viewType === "completed" ? "white" : "gray.100" }}
        fontWeight="700"
        px={2.5}
        h="22px"
        fontSize="11px"
      >
        Completed
      </Button>
    </HStack>
  );

  return (
    <VStack spacing={0} align="stretch" h="100%" bg="white">
      <Helmet>
        <title>{`${currentConfig.title} | Parthoffset`}</title>
      </Helmet>

      <Box px={6} pt={4} pb={2}>
        <Text fontSize="md" fontWeight="700" color="#2D3748">
          {currentConfig.title}
        </Text>
      </Box>

      <Box flex="1" overflow="hidden" px={4} pb={2}>
        <ListingLayout
          columns={currentConfig.columns}
          url={currentConfig.url}
          listUrl={currentConfig.listUrl}
          listRow={currentConfig.listRow}
          updateurl={currentConfig.updateurl}
          createurl={currentConfig.createurl}
          deleteurl={currentConfig.deleteurl}
          moduleName={currentConfig.moduleName}
          ViewComponent={currentConfig.ViewComponent}
          searchFields={currentConfig.searchFields}
          preFilters={preFilters}
          selectedRows={selectedRows}
          setSelectedRows={setSelectedRows}
          reload={reload}
          query={query}
          setQuery={setQuery}
          filters={filters}
          setFilters={setFilters}
          extraButtons={ExtraControlButtons}
          createPermission={false}
          updatePermission={permission?.includes(type === 'job-card-generate' ? 'jobcardgenerate_update' : `${currentConfig.moduleName}_update`)}
          deletePermission={permission?.includes(type === 'job-card-generate' ? 'jobcardgenerate_delete' : `${currentConfig.moduleName}_delete`)}
          viewPermission={true}
          showId={true}
          compactActions={true}
        />
      </Box>
    </VStack>
  );
}
