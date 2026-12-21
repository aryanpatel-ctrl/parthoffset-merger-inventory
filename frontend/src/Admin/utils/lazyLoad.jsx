import { lazy } from "react";
import { Center, Spinner } from "@chakra-ui/react";

/**
 * Every admin / auth page is code-split: a page's JS is downloaded the first time its route
 * is opened (or earlier: the sidebar calls Page.preload() on hover). <Suspense> sits once around
 * the routes (MasterLayout, App.jsx), so pages never need their own Suspense wrapper.
 */

// Spinner sized to the content area (not the whole screen), shown while a page chunk loads
export const PageLoader = ({ minH = "200px" }) => (
  <Center h="100%" w="100%" minH={minH}>
    <Spinner size="lg" color="#275B9B" thickness="3px" />
  </Center>
);

// Full-screen variant for pages that render outside the admin layout (sign-in, reset password)
export const FullPageLoader = () => <PageLoader minH="100vh" />;

const RELOAD_FLAG = "chunk_reload_attempted";

/** A page chunk that could not be downloaded (offline, or an old file name after a deploy) */
export const isChunkLoadError = (error) => {
  const text = `${error?.name || ""} ${error?.message || ""}`;
  return /ChunkLoadError|Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|Unable to preload CSS/i.test(text);
};

// Pages whose chunk failed; ErrorBoundary's Retry calls retryFailedPages() to try them again
const failedPages = new Set();
export const retryFailedPages = () => {
  failedPages.forEach((page) => page.reset());
  failedPages.clear();
};

/**
 * React.lazy plus:
 * - preload(): start downloading the chunk early (sidebar hover); errors are ignored there.
 * - one automatic page reload when the chunk fails while opening the page — after a new deploy the
 *   old hashed chunk names no longer exist on the server. The flag makes sure we reload at most once,
 *   so a real network failure still reaches the error boundary (which offers Reload / Retry).
 * - retry: React.lazy remembers a failed import forever, so a failed page gets a fresh lazy component.
 */
const lazyPage = (factory) => {
  let loading = null; // the import promise, shared by preload and render
  const load = () => {
    if (!loading) {
      loading = factory().catch((error) => {
        loading = null; // the next attempt downloads again
        throw error;
      });
    }
    return loading;
  };

  const loadForRender = () =>
    load()
      .then((module) => {
        try { sessionStorage.removeItem(RELOAD_FLAG); } catch { /* storage unavailable */ }
        return module;
      })
      .catch((error) => {
        let alreadyReloaded = false;
        try { alreadyReloaded = sessionStorage.getItem(RELOAD_FLAG) === "1"; } catch { /* ignore */ }
        if (!alreadyReloaded && isChunkLoadError(error)) {
          try { sessionStorage.setItem(RELOAD_FLAG, "1"); } catch { /* ignore */ }
          window.location.reload();
          return new Promise(() => {}); // keep the old page up while the browser reloads
        }
        failedPages.add(Page);
        throw error;
      });

  let LazyComponent = lazy(loadForRender);
  function Page(props) {
    return <LazyComponent {...props} />;
  }
  Page.preload = () => load().catch(() => undefined);
  Page.reset = () => {
    LazyComponent = lazy(loadForRender);
  };
  return Page;
};

// ---------------- Auth (outside the admin layout) ----------------
export const Signin = lazyPage(() => import("../../modules/auth/pages/Signin"));
export const ForgotPassword = lazyPage(() => import("../../modules/auth/pages/ForgotPassword"));
export const ResetPassword = lazyPage(() => import("../../modules/auth/pages/ResetPassword"));
// Artwork approval page opened by the client from the emailed link (public) and the in-app preview
export const ArtWorkApprovalPage = lazyPage(() => import("../../modules/production/pages/ArtWork/ArtWorkApprovalPage"));
// The supplier's quote page, opened from the RFQ's email / WhatsApp link (public, no sign-in)
export const SupplierQuotePage = lazyPage(() => import("../../modules/public/SupplierQuotePage"));
export const SupplierPoPage = lazyPage(() => import("../../modules/public/SupplierPoPage"));

// ---------------- Admin pages ----------------
// 404 / 403 screens (rarely needed: kept out of the app shell)
export const NotFoundPage = lazyPage(() => import("../pages/StatusPages").then((m) => ({ default: m.NotFoundPage })));
export const ForbiddenPage = lazyPage(() => import("../pages/StatusPages").then((m) => ({ default: m.ForbiddenPage })));
export const Dashboard = lazyPage(() => import("../../modules/dashboard/pages/Home"));
export const Profile = lazyPage(() => import("../../modules/auth/pages/Profile"));
export const Role = lazyPage(() => import("../../modules/auth/pages/Role/Role"));
export const RoleUpdateForm = lazyPage(() => import("../../modules/auth/pages/Role/RoleUpdateForm"));
export const Permission = lazyPage(() => import("../../modules/auth/pages/Permission/Permission"));
export const PermissionUpdateForm = lazyPage(() => import("../../modules/auth/pages/Permission/PermissionUpdateForm"));
export const User = lazyPage(() => import("../../modules/auth/pages/User/User"));
export const UserUpdateForm = lazyPage(() => import("../../modules/auth/pages/User/UserUpdateForm"));
export const ProcessInks = lazyPage(() => import("../../modules/master/pages/ProcessInks/ProcessInks"));
export const CustomerPos = lazyPage(() => import("../../modules/order/pages/CustomerPos/CustomerPos"));
export const PlanningPolicy = lazyPage(() => import("../../modules/master/pages/PlanningPolicy/PlanningPolicy"));
export const StoragePolicy = lazyPage(() => import("../../modules/master/pages/StoragePolicy/StoragePolicy"));
export const OtherMaterials = lazyPage(() => import("../../modules/master/pages/OtherMaterials/OtherMaterials"));
export const Units = lazyPage(() => import("../../modules/master/pages/Units/Units"));
export const UnitConversions = lazyPage(() => import("../../modules/master/pages/Units/UnitConversions"));
export const ItemAttributes = lazyPage(() => import("../../modules/master/pages/ItemAttributes/ItemAttributes"));
export const ItemTemplates = lazyPage(() => import("../../modules/master/pages/ItemTemplates/ItemTemplates"));
export const ItemTemplateDoc = lazyPage(() => import("../../modules/master/pages/ItemTemplates/ItemTemplateDoc"));
export const HsnCodes = lazyPage(() => import("../../modules/master/pages/HsnCodes/HsnCodes"));
export const ItemTaxTemplates = lazyPage(() => import("../../modules/master/pages/ItemTaxTemplates/ItemTaxTemplates"));
export const PriceLists = lazyPage(() => import("../../modules/master/pages/PriceLists/PriceLists"));
export const ItemPrices = lazyPage(() => import("../../modules/master/pages/ItemPrices/ItemPrices"));
export const PaymentTerms = lazyPage(() => import("../../modules/master/pages/PaymentTerms/PaymentTerms"));
export const PaymentTermsTemplates = lazyPage(() => import("../../modules/master/pages/PaymentTerms/PaymentTermsTemplates"));
export const ItemGroups = lazyPage(() => import("../../modules/master/pages/ItemGroups/ItemGroups"));
export const Reasons = lazyPage(() => import("../../modules/master/pages/Reasons/Reasons"));
export const NumberSeries = lazyPage(() => import("../../modules/master/pages/NumberSeries/NumberSeries"));
export const Tools = lazyPage(() => import("../../modules/master/pages/Tools/Tools"));
export const FloorPeople = lazyPage(() => import("../../modules/master/pages/FloorPeople/FloorPeople"));
export const ApprovalRules = lazyPage(() => import("../../modules/master/pages/ApprovalRules/ApprovalRules"));
export const Routings = lazyPage(() => import("../../modules/master/pages/Routings/Routings"));
export const Organisation = lazyPage(() => import("../../modules/master/pages/Organisation/Organisation"));
export const Shifts = lazyPage(() => import("../../modules/master/pages/Shifts/Shifts"));
export const SystemSettings = lazyPage(() => import("../../modules/master/pages/SystemSettings/SystemSettings"));
export const Department = lazyPage(() => import("../../modules/master/pages/Department/Department"));
export const DepartmentUpdateForm = lazyPage(() => import("../../modules/master/pages/Department/DepartmentUpdateForm"));
export const Designation = lazyPage(() => import("../../modules/master/pages/Designation/Designation"));
export const DesignationUpdateForm = lazyPage(() => import("../../modules/master/pages/Designation/DesignationUpdateForm"));
export const Supplier = lazyPage(() => import("../../modules/master/pages/Supplier/Supplier"));
export const SupplierUpdateForm = lazyPage(() => import("../../modules/master/pages/Supplier/SupplierUpdateForm"));
export const Client = lazyPage(() => import("../../modules/master/pages/Client/Client"));
export const ClientUpdateForm = lazyPage(() => import("../../modules/master/pages/Client/ClientUpdateForm"));
export const Machine = lazyPage(() => import("../../modules/master/pages/Machine/Machine"));
export const MachineUpdateForm = lazyPage(() => import("../../modules/master/pages/Machine/MachineUpdateForm"));
export const MachineTypes = lazyPage(() => import("../../modules/master/pages/MachineTypes/MachineTypes"));
export const HolidayLists = lazyPage(() => import("../../modules/master/pages/HolidayLists/HolidayLists"));
export const StockEntryTypes = lazyPage(() => import("../../modules/master/pages/StockEntryTypes/StockEntryTypes"));
export const Category = lazyPage(() => import("../../modules/master/pages/Category/Category"));
export const CategoryUpdateForm = lazyPage(() => import("../../modules/master/pages/Category/CategoryUpdateForm"));
export const PaperType = lazyPage(() => import("../../modules/master/pages/PaperType/PaperType"));
export const PaperTypeUpdateForm = lazyPage(() => import("../../modules/master/pages/PaperType/PaperTypeUpdateForm"));
export const Product = lazyPage(() => import("../../modules/master/pages/Product/Product"));
export const ProductUpdateForm = lazyPage(() => import("../../modules/master/pages/Product/ProductUpdateForm"));
export const ProductHistory = lazyPage(() => import("../../modules/master/pages/Product/ProductHistory"));
export const Paper = lazyPage(() => import("../../modules/master/pages/Paper/Paper"));
export const PaperUpdateForm = lazyPage(() => import("../../modules/master/pages/Paper/PaperUpdateForm"));
export const InkAndChemical = lazyPage(() => import("../../modules/master/pages/InkAndChemical/InkAndChemical"));
export const InkAndChemicalUpdateForm = lazyPage(() => import("../../modules/master/pages/InkAndChemical/InkAndChemicalUpdateForm"));
export const OffsetDie = lazyPage(() => import("../../modules/master/pages/OffsetDie/OffsetDie"));
export const OffsetDieUpdateForm = lazyPage(() => import("../../modules/master/pages/OffsetDie/OffsetDieUpdateForm"));
export const EmbossBlock = lazyPage(() => import("../../modules/master/pages/EmbossBlock/EmbossBlock"));
export const EmbossBlockUpdateForm = lazyPage(() => import("../../modules/master/pages/EmbossBlock/EmbossBlockUpdateForm"));
export const FoilsBlock = lazyPage(() => import("../../modules/master/pages/FoilsBlock/FoilsBlock"));
export const FoilsBlockUpdateForm = lazyPage(() => import("../../modules/master/pages/FoilsBlock/FoilsBlockUpdateForm"));
export const OrderReceived = lazyPage(() => import("../../modules/order/pages/OrderReceived/OrderReceived"));
export const OrderReceivedForm = lazyPage(() => import("../../modules/order/pages/OrderReceived/OrderReceivedForm"));
export const OrderDoc = lazyPage(() => import("../../modules/order/pages/OrderReceived/OrderDoc"));
export const SalesOrderBooking = lazyPage(() => import("../../modules/order/pages/SalesOrderBooking/SalesOrderBooking"));
export const SalesOrderBookingUpdateForm = lazyPage(() => import("../../modules/order/pages/SalesOrderBooking/SalesOrderBookingUpdateForm"));
export const ArtWork = lazyPage(() => import("../../modules/production/pages/ArtWork/ArtWork"));
export const ArtWorkUpdateForm = lazyPage(() => import("../../modules/production/pages/ArtWork/ArtWorkUpdateForm"));
export const JobSheetPreparation = lazyPage(() => import("../../modules/production/pages/JobSheetPreparation/JobSheetPreparation"));
export const JobSheetPreparationUpdateForm = lazyPage(() => import("../../modules/production/pages/JobSheetPreparation/JobSheetPreparationUpdateForm"));
export const Emboss = lazyPage(() => import("../../modules/process_approval/pages/Emboss"));
export const EmbossUpdateForm = lazyPage(() => import("../../modules/process_approval/pages/EmbossUpdateForm"));
export const Foils = lazyPage(() => import("../../modules/process_approval/pages/Foils"));
export const FoilsForm = lazyPage(() => import("../../modules/process_approval/pages/FoilsUpdateForm"));
export const DieDrawing = lazyPage(() => import("../../modules/process_approval/pages/DieDrawing"));
export const DieDrawingForm = lazyPage(() => import("../../modules/process_approval/pages/DieDrawingUpdateForm"));
export const PrintingPlate = lazyPage(() => import("../../modules/process_approval/pages/PrintingPlate"));
export const PrintingPlateForm = lazyPage(() => import("../../modules/process_approval/pages/PrintingPlateUpdateForm"));
export const CoatingPlateForm = lazyPage(() => import("../../modules/process_approval/pages/CoatingPlateUpdateForm"));
export const CoatingPlate = lazyPage(() => import("../../modules/process_approval/pages/CoatingPlate"));
export const ProductionPlanning = lazyPage(() => import("../../modules/manufacturing/pages/ProductionPlanning"));
export const ProductionPlanDoc = lazyPage(() => import("../../modules/manufacturing/pages/ProductionPlanDoc"));
export const JobCardGenerateForm = lazyPage(() => import("../../modules/process_approval/pages/JobCardGenerateForm"));
export const JobCardPrint = lazyPage(() => import("../../modules/process_approval/pages/JobCardPrint"));
export const PendingListing = lazyPage(() => import("../../modules/audit/pages/PendingViews/PendingListing"));
export const AuditLogs = lazyPage(() => import("../../modules/audit/pages/AuditLogs/AuditLogs"));
export const Notifications = lazyPage(() => import("../../modules/notifications/pages/Notifications"));
// Shipping Label + Dispatch modules
export const ShippingLabelListing = lazyPage(() => import("../../modules/shippingLabel/pages/ShippingLabelListing"));
export const ShippingLabelForm = lazyPage(() => import("../../modules/shippingLabel/pages/ShippingLabelForm"));
export const DispatchListing = lazyPage(() => import("../../modules/dispatch/pages/DispatchListing"));
export const DispatchForm = lazyPage(() => import("../../modules/dispatch/pages/DispatchForm"));
export const InventoryDashboard = lazyPage(() => import("../components/topbar/InventoryDashboard"));

// ---------------- Reports ----------------
export const OrderReceivedreport = lazyPage(() => import("../../modules/reports/pages/OrderReceivedreport"));
export const SalesOrderBookingreport = lazyPage(() => import("../../modules/reports/pages/SalesOrderBookingreport"));
export const JobSheetPreparationreport = lazyPage(() => import("../../modules/reports/pages/JobSheetPreparationreport"));
export const ArtWorkreport = lazyPage(() => import("../../modules/reports/pages/ArtWorkreport"));
export const Foilsreport = lazyPage(() => import("../../modules/reports/pages/Foilsreport"));
export const Embossreport = lazyPage(() => import("../../modules/reports/pages/Embossreport"));
export const DieDrawingreport = lazyPage(() => import("../../modules/reports/pages/DieDrawingreport"));
export const PrintingPlatereport = lazyPage(() => import("../../modules/reports/pages/PrintingPlatereport"));
export const CoatingPlatereport = lazyPage(() => import("../../modules/reports/pages/CoatingPlatereport"));
export const JobCardSchedullingreport = lazyPage(() => import("../../modules/reports/pages/JobCardSchedullingreport"));
export const PendingQtyreport = lazyPage(() => import("../../modules/reports/pages/PendingQtyreport"));
export const DetailedProductWiseProgressReport = lazyPage(() => import("../../modules/reports/pages/DetailedProductWiseProgressReport"));
export const ProductDetailReport = lazyPage(() => import("../../modules/reports/pages/ProductDetailReport"));
export const CancelledRecords = lazyPage(() => import("../../modules/reports/pages/CancelledRecords"));

// ---------------- Inventory / Manufacturing ----------------
export const MaterialRequisition = lazyPage(() => import("../../modules/inventory/pages/MaterialRequisition"));
// One page per MR (create, view, edit): the document page of the UI standard
export const MaterialRequisitionDoc = lazyPage(() => import("../../modules/inventory/pages/MaterialRequisitionDoc"));
// New MR is created with the classic form (user decision 2026-10-16); existing MRs open in MaterialRequisitionDoc
export const MaterialRequisitionForm = lazyPage(() => import("../../modules/inventory/pages/MaterialRequisitionForm"));
export const VendorRFQPage = lazyPage(() => import("../../modules/inventory/pages/VendorRFQPage"));
export const VendorRFQForm = lazyPage(() => import("../../modules/inventory/pages/VendorRFQForm"));
export const VendorRFQDoc = lazyPage(() => import("../../modules/inventory/pages/VendorRFQDoc"));
// Quotation Review (Comparative Statement): the reviewer selects a supplier and sends for PO
export const QuotationReview = lazyPage(() => import("../../modules/inventory/pages/QuotationReview"));
export const QuotationReviewDoc = lazyPage(() => import("../../modules/inventory/pages/QuotationReviewDoc"));
export const PurchaseOrderPage = lazyPage(() => import("../../modules/inventory/pages/PurchaseOrderPage"));
export const PurchaseOrderForm = lazyPage(() => import("../../modules/inventory/pages/PurchaseOrderForm"));
export const PurchaseOrderDoc = lazyPage(() => import("../../modules/inventory/pages/PurchaseOrderDoc"));
// Create PO on the RFQ list: the draft PO shown unsaved, created on Confirm
export const PurchaseOrderPreview = lazyPage(() => import("../../modules/inventory/pages/PurchaseOrderPreview"));
export const GoodsReceiptNote = lazyPage(() => import("../../modules/inventory/pages/GoodsReceiptNote"));
export const GoodsReceiptNoteForm = lazyPage(() => import("../../modules/inventory/pages/GoodsReceiptNoteForm"));
export const GoodsReceiptNoteDoc = lazyPage(() => import("../../modules/inventory/pages/GoodsReceiptNoteDoc"));
export const MaterialIssueForm = lazyPage(() => import("../../modules/inventory/pages/MaterialIssueForm"));
export const MaterialIssueDoc = lazyPage(() => import("../../modules/inventory/pages/MaterialIssueDoc"));
export const MaterialReview = lazyPage(() => import("../../modules/inventory/pages/MaterialReview"));
export const MaterialReviewDetail = lazyPage(() => import("../../modules/inventory/pages/MaterialReviewDetail"));
export const StockItemPage = lazyPage(() => import("../../modules/inventory/pages/StockItemPage"));
export const BatchTracePage = lazyPage(() => import("../../modules/inventory/pages/BatchTracePage"));
export const QualityHolds = lazyPage(() => import("../../modules/inventory/pages/QualityHolds"));
export const QualityHoldDoc = lazyPage(() => import("../../modules/inventory/pages/QualityHoldDoc"));
export const StockLotRedirect = lazyPage(() => import("../../modules/inventory/pages/StockLotRedirect"));
export const QualityCheck = lazyPage(() => import("../../modules/inventory/pages/QualityCheck"));
export const QualityCheckDoc = lazyPage(() => import("../../modules/inventory/pages/QualityCheckDoc"));
export const ProductionJobs = lazyPage(() => import("../../modules/manufacturing/pages/ProductionJobs"));
export const ManufacturingHome = lazyPage(() => import("../../modules/manufacturing/pages/ManufacturingHome"));
export const IssueMaterial = lazyPage(() => import("../../modules/manufacturing/pages/IssueMaterial"));
export const Leftovers = lazyPage(() => import("../../modules/manufacturing/pages/Leftovers"));
export const ProductionReceipts = lazyPage(() => import("../../modules/manufacturing/pages/ProductionReceipts"));
export const ShopFloor = lazyPage(() => import("../../modules/manufacturing/pages/ShopFloor"));
export const ShopFloorJob = lazyPage(() => import("../../modules/manufacturing/pages/ShopFloorJob"));
export const MachineScreens = lazyPage(() => import("../../modules/manufacturing/pages/MachineScreens"));
export const ProductionJobDoc = lazyPage(() => import("../../modules/manufacturing/pages/ProductionJobDoc"));
export const FgQualityChecks = lazyPage(() => import("../../modules/manufacturing/pages/FgQualityChecks"));
export const FgQualityCheckDoc = lazyPage(() => import("../../modules/manufacturing/pages/FgQualityCheckDoc"));
export const DowntimeEntries = lazyPage(() => import("../../modules/manufacturing/pages/DowntimeEntries"));
export const DowntimeEntryDoc = lazyPage(() => import("../../modules/manufacturing/pages/DowntimeEntryDoc"));
export const DowntimeAnalysis = lazyPage(() => import("../../modules/manufacturing/pages/DowntimeAnalysis"));
export const ManufacturingReports = lazyPage(() => import("../../modules/manufacturing/pages/ManufacturingReports"));
export const MachinePlanning = lazyPage(() => import("../../modules/manufacturing/pages/MachinePlanning"));
export const MaterialRequirementsPlanning = lazyPage(() => import("../../modules/manufacturing/pages/MaterialRequirementsPlanning"));
export const ScrapYard = lazyPage(() => import("../../modules/manufacturing/pages/ScrapYard"));
export const FinishedGoodsStock = lazyPage(() => import("../../modules/manufacturing/pages/FinishedGoodsStock"));
export const QcCheckLists = lazyPage(() => import("../../modules/manufacturing/pages/QcCheckLists"));
export const ProcessQcDoc = lazyPage(() => import("../../modules/manufacturing/pages/ProcessQcDoc"));
export const PickList = lazyPage(() => import("../../modules/manufacturing/pages/PickList"));
export const JobWorkChallans = lazyPage(() => import("../../modules/manufacturing/pages/JobWorkChallans"));
export const PackingSlips = lazyPage(() => import("../../modules/dispatch/pages/PackingSlips"));
export const PackingSlipDoc = lazyPage(() => import("../../modules/dispatch/pages/PackingSlipDoc"));
export const DeliveryTrips = lazyPage(() => import("../../modules/dispatch/pages/DeliveryTrips"));
export const DeliveryTripDoc = lazyPage(() => import("../../modules/dispatch/pages/DeliveryTripDoc"));
export const Shipments = lazyPage(() => import("../../modules/dispatch/pages/Shipments"));
export const ShipmentDoc = lazyPage(() => import("../../modules/dispatch/pages/ShipmentDoc"));
export const CertificateOfAnalysis = lazyPage(() => import("../../modules/certificateOfAnalysis/pages/CertificateOfAnalysis"));
export const Vehicles = lazyPage(() => import("../../modules/dispatch/pages/Vehicles"));
export const Drivers = lazyPage(() => import("../../modules/dispatch/pages/Drivers"));
export const JobWorkChallanDoc = lazyPage(() => import("../../modules/manufacturing/pages/JobWorkChallanDoc"));
export const SubcontractingOrders = lazyPage(() => import("../../modules/manufacturing/pages/SubcontractingOrders"));
export const SubcontractingOrderDoc = lazyPage(() => import("../../modules/manufacturing/pages/SubcontractingOrderDoc"));
export const SubcontractingReceipts = lazyPage(() => import("../../modules/manufacturing/pages/SubcontractingReceipts"));
export const JobWorkQcList = lazyPage(() => import("../../modules/manufacturing/pages/JobWorkQcList"));
export const RejectionNotes = lazyPage(() => import("../../modules/manufacturing/pages/RejectionNotes"));
export const RejectionNoteDoc = lazyPage(() => import("../../modules/manufacturing/pages/RejectionNoteDoc"));
export const IpqcRequests = lazyPage(() => import("../../modules/manufacturing/pages/IpqcRequests"));
export const WipTransfers = lazyPage(() => import("../../modules/manufacturing/pages/WipTransfers"));
export const WipTransferDoc = lazyPage(() => import("../../modules/manufacturing/pages/WipTransferDoc"));
export const LossClaims = lazyPage(() => import("../../modules/manufacturing/pages/LossClaims"));
export const LossClaimDoc = lazyPage(() => import("../../modules/manufacturing/pages/LossClaimDoc"));
export const SubcontractingReceiptDoc = lazyPage(() => import("../../modules/manufacturing/pages/SubcontractingReceiptDoc"));
export const ProductionReceiptDoc = lazyPage(() => import("../../modules/manufacturing/pages/ProductionReceiptDoc"));
export const OperationCards = lazyPage(() => import("../../modules/manufacturing/pages/OperationCards"));
export const OperationCardDoc = lazyPage(() => import("../../modules/manufacturing/pages/OperationCardDoc"));
export const InventoryTracking = lazyPage(() => import("../../modules/inventory/pages/InventoryTracking"));
export const StockAdjustment = lazyPage(() => import("../../modules/inventory/pages/StockAdjustment"));
export const StockEntry = lazyPage(() => import("../../modules/inventory/pages/StockEntry"));
export const StockEntryDoc = lazyPage(() => import("../../modules/inventory/pages/StockEntryDoc"));
export const StockAdjustmentForm = lazyPage(() => import("../../modules/inventory/pages/StockAdjustmentForm"));
export const StockAdjustmentDoc = lazyPage(() => import("../../modules/inventory/pages/StockAdjustmentDoc"));
export const StockTransfer = lazyPage(() => import("../../modules/inventory/pages/StockTransfer"));
export const StockTransferForm = lazyPage(() => import("../../modules/inventory/pages/StockTransferForm"));
export const Quarantine = lazyPage(() => import("../../modules/inventory/pages/Quarantine"));
// Stock › Low stock: items at or below their reorder level (projected stock), reorder levels, one draft MR
export const StockAging = lazyPage(() => import("../../modules/inventory/pages/StockAging"));
export const SupplierTerms = lazyPage(() => import("../../modules/inventory/pages/SupplierTerms"));
export const GateEntry = lazyPage(() => import("../../modules/inventory/pages/GateEntry"));
export const GateEntryForm = lazyPage(() => import("../../modules/inventory/pages/GateEntryForm"));
export const PurchaseReturn = lazyPage(() => import("../../modules/inventory/pages/PurchaseReturn"));
export const PurchaseReturnDoc = lazyPage(() => import("../../modules/inventory/pages/PurchaseReturnDoc"));
export const DebitNote = lazyPage(() => import("../../modules/inventory/pages/DebitNote"));
export const DebitNoteDoc = lazyPage(() => import("../../modules/inventory/pages/DebitNoteDoc"));
export const StockReconcile = lazyPage(() => import("../../modules/inventory/pages/StockReconcile"));
export const ProcessMaster = lazyPage(() => import("../../modules/master/pages/ProcessMaster/ProcessMaster"));
export const ProcessOptions = lazyPage(() => import("../../modules/master/pages/ProcessOptions/ProcessOptions"));
export const CoatingLamination = lazyPage(() => import("../../modules/master/pages/CoatingLamination/CoatingLamination"));
export const MasterDataCheck = lazyPage(() => import("../../modules/master/pages/MasterDataCheck/MasterDataCheck"));
export const StockProjectedQty = lazyPage(() => import("../../modules/inventory/pages/StockProjectedQty"));
