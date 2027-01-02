import {
  Box,
  Drawer,
  DrawerBody,
  DrawerCloseButton,
  DrawerContent,
  DrawerHeader,
  DrawerOverlay,
  HStack,
  IconButton,
  Image,
  VStack,
} from "@chakra-ui/react";
import {
  BiSolidObjectsHorizontalLeft,
  BiDockLeft,
  BiFolderOpen,
  BiBrush,
  BiPackage,
} from "react-icons/bi";
import { FiBarChart2, FiCalendar, FiClipboard, FiCornerDownLeft, FiDroplet, FiFileText, FiLayers, FiPrinter, FiSliders, FiSettings, FiShoppingCart, FiTrash2, FiBox, FiCheckSquare, FiSearch, FiEdit3, FiActivity, FiGitPullRequest, FiSlash, FiFileText as FiDocument } from "react-icons/fi";
import {
  GiCardboardBoxClosed,
  GiCutDiamond,
  GiChemicalDrop,
  GiIceShield,
  GiNewspaper,
  GiOfficeChair,
} from "react-icons/gi";
import { TbShoppingCartDown } from "react-icons/tb";
import { SiMaterialformkdocs } from "react-icons/si";
import { FaRegMoneyBill1 } from "react-icons/fa6";
import { BsFileEarmarkSpreadsheet, BsPersonVcard, BsFillInboxesFill, BsPrinter, BsBrush } from "react-icons/bs";
import { FiPenTool } from "react-icons/fi";
import { AiOutlineFileDone } from "react-icons/ai";
import { LuBlocks, LuUsers } from "react-icons/lu";
import { PiUserCircleGearLight } from "react-icons/pi";
import { RiShapesLine, RiTextBlock } from "react-icons/ri";
import { MdDraw, MdPrecisionManufacturing } from "react-icons/md";
import Navitem from "../Navitem";
import { inventorySections } from "../../navigation/inventoryMenu";
import { MANUFACTURING_STEPS, manufacturingLink } from "../../../modules/manufacturing/flowSteps";
import GlobalSearch from "../GlobalSearch";
import { useIconOnly } from "../../context/IconOnlyContext";
import { NavLink } from "react-router-dom";
import { useTheme } from "../../context/ThemeContext";
import { useUser } from "../../context/UserContext";
import defaultLogo from "../../../assets/defualtLogo.png";
import defaultSmallLogo from "../../../assets/defualtSmallLogo.svg";
import { FaGraduationCap, FaTruckLoading, FaUserTie, FaBell } from "react-icons/fa";
import { memo, useCallback, useMemo, useState } from "react";
const photoUrl = import.meta.env.VITE_PHOTO_URL;

// navbar

// The current page is not a prop: each Navitem reads the location itself, so a click does not
// re-render the whole sidebar (and the sidebar does not re-render the page)
function Navbar({ isOpen, onClose, isMobile = false }) {
  const { getStyles } = useTheme();
  const { permissionSet, lowerPermissionSet, isSuperAdmin } = useUser();
  const { iconOnly, updateIconOnly } = useIconOnly();

  // The Detailed Product-Wise Progress report: its own right (owner 2026-11-21: never a role's name)
  const isAdminOrSuperAdmin = Boolean(isSuperAdmin || permissionSet.has("productWiseProgress_read"));

  // One top-level group open at a time (TEAM, "Fix Submenu Behavior in Sidebar"): opening a group closes the
  // others; the group holding the current page opens itself (Navitem reports it through onToggle)
  const [openItemName, setOpenItemName] = useState(null);
  const handleToggle = useCallback((name, value) => {
    if (value === true) setOpenItemName(name);
    else if (value === false) setOpenItemName((prev) => (prev === name ? null : prev));
    else setOpenItemName((prev) => (prev === name ? null : name));
  }, []);

  // Industry standard: READ is the base permission — without read access the other permissions
  // are meaningless. lowerPermissionSet is built once in UserContext (case-insensitive O(1) lookup).
  // Built once per permission change (not on every render / click)
  const navItems = useMemo(() => {
  const checkPerms = (moduleName) => {
    if (isSuperAdmin) return true;
    const m = moduleName.toLowerCase();
    // "<module>_read", or the bare module name (TEAM: some roles carry e.g. "notification")
    return lowerPermissionSet.has(`${m}_read`) || lowerPermissionSet.has(m);
  };

  return [
    ...(checkPerms("dashboard")
      ? [
        {
          name: "Dashboard",
          icon: BiSolidObjectsHorizontalLeft,
          link: "/admin/dashboard",
        },
      ]
      : []),
    ...(checkPerms("orderReceived")
      ? [
        // The flow's first step: the client's PO, accepted into one Order per product
        {
          name: "Customer POs",
          icon: TbShoppingCartDown,
          link: "/admin/customer-pos",
        },
        {
          name: "Order Received",
          icon: TbShoppingCartDown,
          link: "/admin/order-received",
        },
      ]
      : []),
    ...(checkPerms("salesOrderBooking")
      ? [
        {
          name: "Sales Order Booking",
          icon: FaRegMoneyBill1,
          link: "/admin/sales-order-booking",
        },
      ]
      : []),
    ...(checkPerms("artWork")
      ? [
        {
          name: "Art Work",
          icon: MdDraw,
          link: "/admin/art-work",
        },
      ]
      : []),
    {
      name: "Job Sheet",
      icon: BsPersonVcard,
      link: "/admin",
      subComponents: [
        ...(checkPerms("jobSheetPreparation")
          ? [
            {
              name: "Job Sheet Preparation",
              icon: BsFileEarmarkSpreadsheet,
              link: "/job-sheet-preparation",
            },
          ]
          : []),
        // Job Card Scheduling became Manufacturing › 1 Production Planning (owner 2026-11-19)
      ],
    },

    // Manufacturing, built again step by step (owner 2026-12-24): every screen of the flow in its order; one not
    // built yet opens the Coming soon page (flowSteps.js)
    ...(isSuperAdmin || permissionSet.has("jobcardgenerate_read")
      ? [{
        name: "Manufacturing",
        icon: MdPrecisionManufacturing,
        link: "/admin",
        subComponents: MANUFACTURING_STEPS.map((s) => ({
          name: s.name,
          icon: s.icon,
          link: manufacturingLink(s),
          ...(s.built ? {} : { soon: true }),
        })),
      }]
      : []),

    {
      name: "Process Approval",
      icon: FiSettings,
      link: "/admin",
      subComponents: [
        ...(checkPerms("foils")
          ? [
            {
              name: "Foils",
              icon: BsFillInboxesFill,
              link: "/foils",
            },
          ]
          : []),
        ...(checkPerms("emboss")
          ? [
            {
              name: "Emboss",
              icon: BsFileEarmarkSpreadsheet,
              link: "/emboss",
            },
          ]
          : []),
        ...(checkPerms("dieDrawing")
          ? [
            {
              name: "Die Drawing",
              icon: FiPenTool,
              link: "/die-drawing",
            },
          ]
          : []),
        ...(checkPerms("printingPlate")
          ? [
            {
              name: "Printing Plate",
              icon: BsPrinter,
              link: "/printing-plate",
            },
          ]
          : []),
        ...(checkPerms("coatingPlate")
          ? [
            {
              name: "Coating Plate",
              icon: BsBrush,
              link: "/coating-plate",
            },
          ]
          : []),
        // Our stock kept at tooling vendors (owner 2026-12-26)
        ...(["printingPlate", "coatingPlate", "dieDrawing", "foils", "emboss"].some((k) => checkPerms(k))
          ? [
            {
              name: "Stock at vendors",
              icon: BsFileEarmarkSpreadsheet,
              link: "/vendor-stock",
            },
          ]
          : []),
      ],
    },

    {
      name: "Master",
      icon: BiFolderOpen,
      link: "/admin",
      subComponents: [
        ...(checkPerms("user")
          ? [
            {
              name: "User",
              icon: LuUsers,
              link: "/user",
            },
          ]
          : []),
        ...(checkPerms("department")
          ? [
            {
              name: "Department",
              icon: GiOfficeChair,
              link: "/department",
            },
          ]
          : []),
        ...(checkPerms("designation")
          ? [
            {
              name: "Designation",
              icon: FaGraduationCap,
              link: "/designation",
            },
          ]
          : []),
        // One Supplier screen (owner 2026-12-13): material suppliers, tooling vendors and job workers, a tab each
        ...(checkPerms("supplier") || checkPerms("vendor")
          ? [
            {
              name: "Supplier",
              icon: FaTruckLoading,
              link: "/supplier",
            },
          ]
          : []),
        ...(checkPerms("client")
          ? [
            {
              name: "Client",
              icon: FaUserTie,
              link: "/client",
            },
          ]
          : []),
        ...(checkPerms("product")
          ? [
            {
              name: "Product",
              icon: GiCardboardBoxClosed,
              link: "/product",
            },
          ]
          : []),
        // The factory's masters (owner 2026-11-19: master data in Master, not in Manufacturing › Setup): its machines, one
        // Process Master (what each process is, needs, runs on and its standard figures), its tools and its employees
        ...(checkPerms("machine")
          ? [
            { name: "Machines", icon: MdPrecisionManufacturing, link: "/machine" },
            { name: "Process Master", icon: FiSliders, link: "/process-master" },
            { name: "Tools", icon: LuBlocks, link: "/tools" },
          ]
          : []),
        // Owner 2026-12-14 (the final flow): the QC templates a Process Master step is checked by
        ...(isSuperAdmin || permissionSet.has("jobcardgenerate_read") ? [{ name: "QC Templates", icon: FiSliders, link: "/qc-check-lists" }, { name: "QC Instruments", icon: FiSliders, link: "/qc-instruments" }] : []),
        // ERPNext's Workstation Type (report 2026-12-01 item 10)
        ...(checkPerms("machineType") ? [{ name: "Workstation Types", icon: MdPrecisionManufacturing, link: "/machine-types" }] : []),
        // ERPNext's Holiday List (report 2026-12-01 item 22): the days capacity planning skips
        ...(checkPerms("holidayList") ? [{ name: "Holiday List", icon: FiCalendar, link: "/holiday-lists" }] : []),
        // ERPNext's Stock Entry Type (package P4)
        ...(checkPerms("stockEntryType") ? [{ name: "Stock Entry Types", icon: FiCalendar, link: "/stock-entry-types" }] : []),
        ...(checkPerms("floorPerson")
          ? [{ name: "Employees", icon: LuUsers, link: "/floor-people" }]
          : []),
        // ERPNext's Vehicle and Driver (owner 2026-12-02): what a Delivery Trip goes with, kept by whoever dispatches
        ...(checkPerms("dispatch")
          ? [
            { name: "Vehicle", icon: FaTruckLoading, link: "/vehicles" },
            { name: "Driver", icon: LuUsers, link: "/drivers" },
          ]
          : []),
        ...(checkPerms("category")
          ? [
            {
              name: "Category & Paper Type",
              icon: FiLayers,
              link: "/category",
            },
          ]
          : []),
        ...(checkPerms("paperType")
          ? [
            {
              name: "Paper Type",
              icon: FiFileText,
              link: "/paper-type",
            },
          ]
          : []),
        // Owner 2026-11-21: what the order's Process Selection offers (laminations, coatings, bindings, pestings, emboss types)
        // The same rights as its route (routesRegistry /process-options)
        ...(["lamination", "coating", "binding", "pesting", "emboss_type", "foil_type", "box_style", "nvz", "label_type", "prepress_check"].some((k) => checkPerms(k))
          ? [{ name: "Process Options", icon: FiSliders, link: "/process-options" }]
          : []),
        // Owner 2026-12-12: the coating and lamination film masters a job's coating and film Kg come from
        ...(["coating", "lamination"].some((k) => checkPerms(k))
          ? [{ name: "Coating & Lamination", icon: FiSliders, link: "/coating-lamination" }]
          : []),
        // Owner 2026-12-12: what the masters the jobs read still miss, each record a click from its form
        ...(["paper", "machine"].some((k) => checkPerms(k))
          ? [{ name: "Master Data Check", icon: FiSliders, link: "/master-data-check" }]
          : []),
      ],
    },
    {
      name: "Material",
      icon: SiMaterialformkdocs,
      link: "/admin",
      subComponents: [
        ...(checkPerms("paper")
          ? [
            {
              name: "Paper",
              icon: GiNewspaper,
              link: "/paper",
            },
          ]
          : []),
        ...(checkPerms("inkAndChemical")
          ? [
            {
              name: "Ink And Chemical",
              icon: GiChemicalDrop,
              link: "/ink-and-chemical",
            },
          ]
          : []),
        ...(checkPerms("paper") || checkPerms("inkAndChemical")
          ? [
            {
              name: "Other Materials",
              icon: FiBox,
              link: "/other-materials",
            },
          ]
          : []),
        // The item master's own masters (report 2026-12-01): paper quality and mill, the item group tree, HSN codes
        ...(checkPerms("paper") ? [{ name: "Item Templates", icon: GiNewspaper, link: "/item-templates" }] : []),
        ...(checkPerms("itemAttribute") ? [{ name: "Item Attributes", icon: FiSliders, link: "/item-attributes" }] : []),
        ...(checkPerms("itemGroup") ? [{ name: "Item Groups", icon: FiLayers, link: "/item-groups" }] : []),
        ...(checkPerms("hsn") ? [{ name: "GST HSN Codes", icon: FiFileText, link: "/hsn-codes" }] : []),
        // GST as ERPNext's Item Tax Template, and the rates lines start from (Price List, Item Price)
        ...(checkPerms("itemTaxTemplate") ? [{ name: "Item Tax Templates", icon: FiFileText, link: "/item-tax-templates" }] : []),
        ...(checkPerms("priceList") ? [{ name: "Price Lists", icon: FiLayers, link: "/price-lists" }] : []),
        ...(checkPerms("itemPrice") ? [{ name: "Item Prices", icon: FiBarChart2, link: "/item-prices" }] : []),
        // The suppliers' and clients' payment terms with their credit days (ERPNext: Payment Terms Template)
        ...(checkPerms("paymentTerm") ? [{ name: "Payment Term", icon: FiFileText, link: "/payment-terms" }] : []),
        ...(checkPerms("paymentTermsTemplate") ? [{ name: "Payment Terms Template", icon: FiFileText, link: "/payment-terms-templates" }] : []),
        // The units of measure every unit box offers (ERPNext: UOM; were a list in the code)
        ...(checkPerms("unit")
          ? [{ name: "Units", icon: FiSliders, link: "/units" }, { name: "Unit Conversions", icon: FiSliders, link: "/unit-conversions" }]
          : []),
        // Offset Die, Emboss Block and Foils Block are tabs of Master › Tools (owner 2026-11-19: one Tool master, plates too)
      ],
    },

    {
      name: "Reports",
      icon: FiBarChart2,
      link: "/admin",
      subComponents: [
        ...(checkPerms("orderreceivedreport")
          ? [
            {
              name: "Order Received",
              icon: FiFileText,
              link: "/orderReceivedreport",
            },
          ]
          : []),
        ...(checkPerms("salesOrderBookingReport")
          ? [
            {
              name: "Sales Order Booking",
              icon: FiShoppingCart,
              link: "/salesorderbookingreport",
            },
          ]
          : []),
        ...(checkPerms("artWorkReport")
          ? [
            {
              name: "ArtWork",
              icon: BiBrush,
              link: "/artworkreport",
            },
          ]
          : []),
        ...(checkPerms("pendingQtyReportUpdated") || checkPerms("pendingQty")
          ? [
            {
              name: "Pending Qty",
              icon: FiFileText,
              link: "/pendingqtyreport",
            },
          ]
          : []),
        ...(isAdminOrSuperAdmin
          ? [
            {
              name: "Detailed Product-Wise Progress",
              icon: BsFileEarmarkSpreadsheet,
              link: "/detailedproductwiseprogressreport",
            },
          ]
          : []),
        ...(checkPerms("jobSheetPreparationReport")
          ? [
            {
              name: "Job Sheet Preparation",
              icon: FiClipboard,
              link: "/jobSheetpreparationreport",
            },
          ]
          : []),
        ...(checkPerms("jobcardgenerate")
          ? [
            {
              name: "Job Plan",
              icon: FiClipboard,
              link: "/reports/job-plans",
            },
          ]
          : []),
        ...(checkPerms("foilsReport")
          ? [
            {
              name: "Foils",
              icon: FiLayers,
              link: "/foilsreport",
            },
          ]
          : []),
        ...(checkPerms("embossReport")
          ? [
            {
              name: "Emboss",
              icon: GiCutDiamond,
              link: "/embossreport",
            },
          ]
          : []),
        ...(checkPerms("dieDrawingReport")
          ? [
            {
              name: "DieDrawing",
              icon: FiPenTool,
              link: "/diedrawingreport",
            },
          ]
          : []),
        ...(checkPerms("printingPlateReport")
          ? [
            {
              name: "Printing Plate",
              icon: FiPrinter,
              link: "/printingplatereport",
            },
          ]
          : []),
        ...(checkPerms("coatingPlateReport")
          ? [
            {
              name: "Coating Plate",
              icon: FiDroplet,
              link: "/coatingplatereport",
            },
          ]
          : []),
        // The same report rights as its route (Admin.Routes /reports/cancelled-records)
        ...(["salesOrderBookingReport", "artWorkReport", "jobSheetReport", "dieDrawingReport", "foilsReport", "embossReport", "printingPlateReport", "coatingPlateReport"].some((k) => checkPerms(k))
          ? [
            {
              name: "Cancelled Records",
              icon: FiSlash,
              link: "/reports/cancelled-records",
            },
          ]
          : []),
      ],
    },

    // Inventory, Stores, Stock: three sections in the order of the work, each link gated by its page's permission
    // (src/Admin/navigation/inventoryMenu.js)
    ...inventorySections({ permissionSet, isSuperAdmin }),

    {
      name: "Settings",
      icon: FiSettings,
      link: "/admin",
      subComponents: [
        ...(checkPerms("role")
          ? [
            {
              name: "Role",
              icon: PiUserCircleGearLight,
              link: "/role",
            },
          ]
          : []),
        ...(checkPerms("permission")
          ? [
            {
              name: "Permission",
              icon: GiIceShield,
              link: "/permission",
            },
          ]
          : []),
        ...(checkPerms("deletelogs")
          ? [
            {
              name: "Audit Logs",
              icon: FiTrash2,
              link: "/audit-logs",
            },
          ]
          : []),
        ...(checkPerms("notification")
          ? [
            {
              name: "Notifications",
              icon: FaBell,
              link: "/notifications",
            },
          ]
          : []),
        ...(checkPerms("inventorySettings")
          ? [
            {
              name: "Process Inks",
              icon: FiDroplet,
              link: "/process-inks",
            },
            {
              name: "System Settings",
              icon: FiSliders,
              link: "/system-settings",
            },
            {
              name: "Number Series",
              icon: FiSliders,
              link: "/number-series",
            },
          ]
          : []),
        ...(checkPerms("inventoryStock")
          ? [
            {
              name: "Planning Policy",
              icon: FiSliders,
              link: "/planning-policy",
            },
            {
              name: "Storage Policy",
              icon: FiSliders,
              link: "/storage-policy",
            },
          ]
          : []),
        ...(checkPerms("inventoryLocation")
          ? [
            {
              name: "Organisation",
              icon: FiLayers,
              link: "/organisation",
            },
          ]
          : []),
        ...(lowerPermissionSet.has("workflow_manage") || isSuperAdmin
          ? [
            {
              name: "Approval Rules",
              icon: FiClipboard,
              link: "/approval-rules",
            },
          ]
          : []),
      ],
    },
    // Dispatch (owner 2026-12-02: one folder, in the order of the work; ERPNext's Stock › Delivery): the challan, its
    // Packing Slips, the shipper labels. The rights their routes and the server check
    {
      name: "Dispatch",
      icon: FaTruckLoading,
      link: "/admin",
      subComponents: [
        ...(checkPerms("dispatch")
          ? [
            { name: "Dispatch", icon: FaTruckLoading, link: "/dispatch" },
            { name: "Packing Slip", icon: BiPackage, link: "/dispatch/packing-slip" },
            { name: "Delivery Trip", icon: FaTruckLoading, link: "/dispatch/delivery-trip" },
            { name: "Shipment", icon: BiPackage, link: "/dispatch/shipment" },
          ]
          : []),
        ...(checkPerms("shippingLabel")
          ? [{ name: "Shipping Label", icon: BiPackage, link: "/shipping-label" }]
          : []),
        // The old team's Certificate of Analysis (after Shipping Label): its own right, coa_read
        ...(checkPerms("coa")
          ? [{ name: "Certificate of Analysis", icon: AiOutlineFileDone, link: "/certificate-of-analysis" }]
          : []),
      ],
    },
  ].filter((navItem) => !(navItem.subComponents && navItem.subComponents.length === 0)); // groups with no permitted page
  }, [isSuperAdmin, isAdminOrSuperAdmin, lowerPermissionSet, permissionSet]);

  // A render function (not a component defined here): a component created on every render would be
  // re-mounted each time, and every sidebar group would forget that it was open
  const renderNavContent = (isMobile = false) => (
    <VStack spacing={0} py={isMobile ? 0 : 5} p={0} w="100%">
      {!isMobile && (
        <HStack
          spacing={1}
          w="100%"
          justifyContent="space-between"
          background="#ECF4FF"
        >
          <NavLink to={isSuperAdmin || lowerPermissionSet.has("dashboard_read") || lowerPermissionSet.has("dashboard") ? "/admin/dashboard" : "/admin/profile"} style={{ width: "100%" }}>
            <HStack
              w="100%"
              height="100%"
              justifyContent={iconOnly ? "center" : "left"}
              p={3}
            >
              <Image
                src={iconOnly ? defaultSmallLogo : defaultLogo}
                alt="Parth Offset"
                height={iconOnly ? "30px" : "35px"}
                fallbackSrc={defaultLogo}
              />
            </HStack>
          </NavLink>
          {!iconOnly && (
            <IconButton
              size="sm"
              icon={<BiDockLeft />}
              display={{ base: "none", md: "flex" }}
              bgColor="white"
              fontSize="25px"
              color="#727272"
              onClick={() => updateIconOnly(!iconOnly)}
            />
          )}
        </HStack>
      )}

      <VStack
        w="100%"
        spacing={0}
        borderTop={isMobile ? "none" : "none"}
        align="flex-start"
      >
        {navItems.map((navItem) => (
          <Box key={navItem.name} w="100%">
            <Navitem
              name={navItem.name}
              icon={navItem.icon}
              link={navItem.link}
              subComponents={navItem.subComponents}
              iconOnly={iconOnly}
              onClose={isMobile ? onClose : undefined}
              isOpen={openItemName === navItem.name}
              onToggle={(value) => handleToggle(navItem.name, value)}
            />
          </Box>
        ))}
      </VStack>
    </VStack>
  );

  return (
    <>
      {/* Page search (Cmd/Ctrl + K): mounted once, with the same permission-filtered pages as the sidebar */}
      {!isMobile && <GlobalSearch navItems={navItems} />}

      {/* Desktop Sidebar */}
      {!isMobile && (
        <Box
          h="100%"
          w="100%"
          overflowY="auto"
          display={{ base: "none", md: "flex" }}
        >
          {renderNavContent()}
        </Box>
      )}

      {/* Mobile Drawer */}
      {isMobile && (
        <Drawer placement="left" onClose={onClose} isOpen={isOpen} size="full">
          <DrawerOverlay />
          <DrawerContent>
            <DrawerHeader>
              <HStack justifyContent="center">
                <Image
                  src={defaultLogo}
                  alt="ParthOffset"
                  height="30px"
                  fallbackSrc={`${photoUrl}/fallback.png`}
                />
              </HStack>
              <DrawerCloseButton />
            </DrawerHeader>
            <DrawerBody bgColor={getStyles("bg2")} p={0}>
              {renderNavContent(true)}
            </DrawerBody>
          </DrawerContent>
        </Drawer>
      )}
    </>
  );
}

export default memo(Navbar);
