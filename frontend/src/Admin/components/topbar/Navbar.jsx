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
  GiChemicalDrop,
  GiCutDiamond,
  GiIceShield,
  GiNewspaper,
  GiOfficeChair,
} from "react-icons/gi";
import { TbShoppingCartDown, TbTools } from "react-icons/tb";
import { SiMaterialformkdocs } from "react-icons/si";
import { FaRegMoneyBill1 } from "react-icons/fa6";
import { BsFileEarmarkSpreadsheet, BsPersonVcard, BsShop, BsFillInboxesFill, BsPrinter, BsBrush } from "react-icons/bs";
import { FiPenTool } from "react-icons/fi";
import { AiOutlineFileDone } from "react-icons/ai";
import { LuBlocks, LuUsers } from "react-icons/lu";
import { PiUserCircleGearLight } from "react-icons/pi";
import { RiShapesLine, RiTextBlock } from "react-icons/ri";
import { MdDraw, MdPrecisionManufacturing } from "react-icons/md";
import Navitem from "../Navitem";
import { inventorySections } from "../../navigation/inventoryMenu";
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
  const { permissionSet, lowerPermissionSet, isSuperAdmin, user } = useUser();
  const { iconOnly, updateIconOnly } = useIconOnly();

  // A role named Admin or Super Admin (TEAM: the Detailed Product-Wise Progress report)
  const isAdminOrSuperAdmin = useMemo(() => {
    const isAdmin = user?.roles?.some((role) => {
      const name = typeof role === "object" ? role?.roleName : role;
      return name && (name.toLowerCase().trim() === "admin" || name.toLowerCase().trim() === "super admin");
    });
    return Boolean(isSuperAdmin || isAdmin);
  }, [user, isSuperAdmin]);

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
          name: "Home",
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
      name: "Job Card",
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
            {
              name: "Gang Jobs",
              icon: BsFileEarmarkSpreadsheet,
              link: "/gang-jobs",
            },
          ]
          : []),
        ...(checkPerms("jobcardgenerate")
          ? [
            {
              name: "Job Card Scheduling",
              icon: AiOutlineFileDone,
              link: "/job-card-generate",
            },
          ]
          : []),
      ],
    },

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
        ...(checkPerms("supplier")
          ? [
            {
              name: "Supplier",
              icon: FaTruckLoading,
              link: "/supplier",
            },
          ]
          : []),
        ...(checkPerms("vendor")
          ? [
            {
              name: "Vendor",
              icon: BsShop,
              link: "/vendor",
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
        ...(checkPerms("machine")
          ? [
            {
              name: "Machine",
              icon: TbTools,
              link: "/machine",
            },
            {
              name: "Process Master",
              icon: TbTools,
              link: "/process-master",
            },
          ]
          : []),
        ...(checkPerms("materialRule")
          ? [
            {
              name: "Material Rules",
              icon: FiSliders,
              link: "/material-rules",
            },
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
        ...(checkPerms("offsetDie")
          ? [
            {
              name: "Offset Die",
              icon: RiShapesLine,
              link: "/offset-die",
            },
          ]
          : []),
        ...(checkPerms("embossBlock")
          ? [
            {
              name: "Emboss Block",
              icon: LuBlocks,
              link: "/emboss-block",
            },
          ]
          : []),
        ...(checkPerms("foilsBlock")
          ? [
            {
              name: "Foils Block",
              icon: RiTextBlock,
              link: "/foils-block",
            },
          ]
          : []),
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
        ...(checkPerms("jobcardgenerate") || checkPerms("jobcardgeneratereport")
          ? [
            {
              name: "Job Card Scheduling",
              icon: AiOutlineFileDone,
              link: "/jobcardschedullingreport",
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
        ...(checkPerms("salesOrderBookingReport") || checkPerms("artWorkReport") || checkPerms("foilsReport") || checkPerms("embossReport")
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

    // Manufacturing (backend/docs/manufacturing-erp-flow.md): the jobs in production, ERPNext's Work Orders
    {
      name: "Manufacturing",
      icon: MdPrecisionManufacturing,
      link: "/admin",
      subComponents: [
        ...(checkPerms("jobcardgenerate") ? [{ name: "Production Jobs", icon: FiActivity, link: "/manufacturing/jobs" }, { name: "Operation Cards", icon: FiClipboard, link: "/manufacturing/operation-cards" }, { name: "FG Quality Checks", icon: FiCheckSquare, link: "/manufacturing/quality" }, { name: "QC Check Lists", icon: FiCheckSquare, link: "/manufacturing/qc-check-lists" }, { name: "Downtime Entries", icon: FiSlash, link: "/manufacturing/downtime" }, { name: "Downtime Analysis", icon: FiBarChart2, link: "/manufacturing/downtime-analysis" }, { name: "Plant Floor", icon: FiLayers, link: "/manufacturing/floor" }, { name: "Job Work Challans", icon: FiCornerDownLeft, link: "/manufacturing/job-work" }, { name: "Scrap Yard", icon: FiTrash2, link: "/manufacturing/scrap" }, { name: "Machine Planning", icon: FiCalendar, link: "/manufacturing/planning" }, { name: "Manufacturing Reports", icon: FiFileText, link: "/manufacturing/reports/jobs" }] : []),
      ],
    },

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
        ...(checkPerms("shift")
          ? [
            {
              name: "Shifts",
              icon: FiCalendar,
              link: "/shifts",
            },
          ]
          : []),
        ...(checkPerms("reason")
          ? [
            {
              name: "Reasons",
              icon: FiClipboard,
              link: "/reasons",
            },
          ]
          : []),
        ...(checkPerms("floorPerson")
          ? [
            {
              name: "Floor People",
              icon: FiLayers,
              link: "/floor-people",
            },
          ]
          : []),
        ...(checkPerms("operationStandard")
          ? [
            {
              name: "Operation Standards",
              icon: FiSliders,
              link: "/operation-standards",
            },
          ]
          : []),
        ...(checkPerms("routing")
          ? [
            {
              name: "Routings",
              icon: FiLayers,
              link: "/routings",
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
    {
      name: "Shipping Label",
      icon: BiPackage,
      link: "/admin/shipping-label",
    },
    {
      name: "Dispatch",
      icon: FaTruckLoading,
      link: "/admin/dispatch",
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
