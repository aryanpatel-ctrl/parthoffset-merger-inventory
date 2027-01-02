import {
  Avatar,
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  Button,
  HStack,
  Icon,
  IconButton,
  Kbd,
  Menu,
  MenuButton,
  MenuItem,
  MenuList,
  Stack,
  Text,
  VStack,
  Tooltip,
  Box,
  useDisclosure,
  Drawer,
  DrawerOverlay,
  DrawerContent,
  DrawerCloseButton,
  DrawerHeader,
  DrawerBody,
  Card,
  Image,
  Badge,
  Divider,
  Flex,
  Popover,
  PopoverTrigger,
  PopoverContent,
  PopoverHeader,
  PopoverBody,
  PopoverArrow,
} from "@chakra-ui/react";
import React, { useMemo } from "react";
import { FaSignOutAlt, FaUser, FaBell } from "react-icons/fa";
import CustomAlertDialog from "../CustomAlertDialog";
import WhatsAppConnect from "../WhatsAppConnect";
import ScanBox from "../ScanBox";
import MovesWaiting from "../../../shared/scan/MovesWaiting";
import { useUser } from "../../context/UserContext";
import { useNotifications } from "../../context/NotificationContext";
import { useBreadCumb } from "../../context/BreadcumbContext";
import { useLocation, useNavigate } from "react-router-dom";
import { useRegistryCrumbs } from "../../navigation/useRegistryCrumbs";
import { BiDockRight } from "react-icons/bi";
import { FiSearch } from "react-icons/fi";
import { OPEN_GLOBAL_SEARCH, isMac } from "../globalSearchEvents";
import { useIconOnly } from "../../context/IconOnlyContext";
import { useTheme } from "../../context/ThemeContext";
import { IoIosDocument, IoMdMail } from "react-icons/io";
import { HiBuildingOffice2 } from "react-icons/hi2";
import { authService } from "../../../api/services";
import { formatDateTimeForDisplay } from "../../../utils/dateHelpers";
const photoUrl = import.meta.env.VITE_PHOTO_URL;

export default function Breadcumb() {
  const { getStyles } = useTheme();
  const { user, permission } = useUser();
  const { breadCumb } = useBreadCumb();
  const navigate = useNavigate();
  const { pathname: currentUrl } = useLocation();
  const registry = useRegistryCrumbs(currentUrl);
  // Derived during render (an effect + state rendered the old crumbs for one frame on every navigation).
  // Starts with "" (the part before /admin): formatCrumbLink builds "/<crumb>/..." links from it
  const crumbs = useMemo(
    () => (currentUrl ? currentUrl.split("/").filter((crumb) => crumb !== "admin") : []),
    [currentUrl]
  );

  const hasNotificationPermission = () => {
    if (!permission) return false;
    const readPerm = 'notification_read';
    return permission.some((p) => {
      const normalizedPerm = String(p).toLowerCase();
      return normalizedPerm === readPerm || normalizedPerm === 'notification';
    });
  };
  const { iconOnly, updateIconOnly } = useIconOnly();
  const { isOpen, onOpen, onClose } = useDisclosure();
  const {
    unreadNotifications,
    markNotificationRead,
  } = useNotifications();
  const objectIdPattern = /^[0-9a-fA-F]{24}$/;
  const actionCrumbs = ["create", "edit", "update", "view", "compare", "quotes", "return"];

  const formatCrumb = (crumb) => {
    if (!crumb) return "";
    // Custom display names for specific routes
    const displayNameMap = {
      "cancelled-records": "Cancelled Records",
      "orderReceivedreport": "Order Received Report",
      "salesorderbookingreport": "Sales Order Booking Report",
      "artworkreport": "ArtWork Report",
      "pendingqtyreport": "Pending Qty Report",
      "detailedproductwiseprogressreport": "Detailed Product-Wise Progress Report",
      "jobSheetpreparationreport": "Job Sheet Preparation Report",
      "foilsreport": "Foils Report",
      "embossreport": "Emboss Report",
      "diedrawingreport": "Die Drawing Report",
      "printingplatereport": "Printing Plate Report",
      "coatingplatereport": "Coating Plate Report",
      "vendor-stock": "Stock at vendors",
    };
    if (objectIdPattern.test(crumb)) return breadCumb;
    if (displayNameMap[crumb]) return displayNameMap[crumb];
    return crumb
      .replaceAll("-", " ")
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  };

  const formatSecondCrumb = (crumb) => {
    if (objectIdPattern.test(crumb)) return breadCumb;

    // Singularization logic
    const singularMap = {
      leads: "Lead",
      staffs: "Staff",
      promotions: "Promotion",
      campaigns: "Campaign",
      referrals: "Referral",
      occasions: "Occasion",
      "products-list": "Product",
      "product-categories": "Product Category",
      attributes: "Attribute",
      attributesType: "Attributes Type",
      "slider-list": "Slider",
      "slider-items": "Slider Item",
      collections: "Collection",
      banners: "Banner",
      coupons: "Coupon",
      roles: "Role",
      permissions: "Permission",
      "cancelled-records": "Cancelled Records",
    };

    const formatted = crumb
      ?.replaceAll("-", " ")
      .split(" ")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");

    return singularMap[crumb] || formatted;
  };

  const formatCrumbLink = (crumb) => {
    const inventoryListRouteMap = {
      "material-requisition": "inventory/material-requisition",
      review: "inventory/review",
      "vendor-rfq": "inventory/vendor-rfq",
      "purchase-order": "inventory/purchase-order",
      grn: "inventory/grn",
      "material-issue": "manufacturing/material-issue",
      stock: "manufacturing/tracking",
      "stock-reconcile": "inventory/stock-reconcile",
      "stock-adjustment": "inventory/stock-adjustment",
      "purchase-return": "inventory/purchase-return",
      "debit-note": "inventory/debit-note",
    };

    if (crumb === "Dashboard") {
      return "dashboard";
    }

    if (crumbs[0] === "inventory" && inventoryListRouteMap[crumb]) {
      return inventoryListRouteMap[crumb];
    }

    if (crumbs[0] === "manufacturing" && crumb === "manufacturing") {
      return "manufacturing/jobs";
    }

    let link = ``;
    crumbs.forEach((crumbName) => {
      if (crumbs.indexOf(crumbName) <= crumbs.indexOf(crumb))
        link = link + crumbName + "/";
    });
    const normalizedLink = link.slice(0, link.length - 1);

    if (normalizedLink === "inventory") {
      return "inventory/dashboard";
    }

    return normalizedLink;
  };

  // No leading "Dashboard" crumb (TEAM)
  const breadcrumbItems = crumbs.filter(Boolean);

  const isClickableCrumb = (crumb, index) => {
    const isLastCrumb = index === breadcrumbItems.length - 1;
    return !isLastCrumb && !actionCrumbs.includes(crumb) && !objectIdPattern.test(crumb);
  };

  const signout = async () => {
    try {
      const response = await authService.logout();
      if (response.status === true) {
        window.location.href = "/admin/sign-in";
      }
    } catch (error) {
      console.log("Error in Sign out", error);
    }
  };

  const last = crumbs[crumbs.length - 1];
  const secondLast = crumbs[crumbs.length - 2];
  const thirdLast = crumbs[crumbs.length - 3];
  let title = "";

  if (["create", "edit", "update", "view"].includes(last)) {
    title = `${formatCrumb(last)} ${formatSecondCrumb(secondLast)}`;
  } else if (
    objectIdPattern.test(last) &&
    ["create", "edit", "update", "view"].includes(secondLast)
  ) {
    title = `${formatCrumb(secondLast)} ${formatSecondCrumb(thirdLast)}`;
  } else {
    title = formatCrumb(last);
  }

  const pageTitle = registry ? registry.heading || registry.title : title;

  return (
    <Stack
      direction={"row"}
      w={"100%"}
      justifyContent={"space-between"}
      // px={{ base: 0, md: 5 }}
      // py={2}
      h={"100%"}
      alignItems={"center"}
    // borderBottom={"1px solid #D1D1D1"}
    >
      <HStack>
        {iconOnly && (
          <IconButton
            icon={<BiDockRight />}
            {...getStyles(["sidebarToggler"])}
            onClick={() => updateIconOnly(!iconOnly)}
          />
        )}
        <VStack
          justifyContent={"flex-start"}
          alignItems={"flex-start"}
          spacing={0}
        // pt={2}
        >
          {registry ? (
            (registry.items.length > 2 || registry.route?.docPage) && (
              <Breadcrumb {...getStyles(["breadcumb", "cumbs"])}>
                {registry.items.map((item, index) => (
                  <BreadcrumbItem key={`${item.label}-${index}`}>
                    {item.to ? (
                      <BreadcrumbLink onClick={() => navigate(item.to)}>{item.label}</BreadcrumbLink>
                    ) : (
                      <Text>{item.label}</Text>
                    )}
                  </BreadcrumbItem>
                ))}
              </Breadcrumb>
            )
          ) : breadcrumbItems.length > 2 && (
            <Breadcrumb {...getStyles(["breadcumb", "cumbs"])}>
              {breadcrumbItems.map((crumb, index) => (
                <BreadcrumbItem key={`${crumb}-${index}`}>
                  <Tooltip
                    label={formatCrumb(crumb)}
                    hasArrow
                    isDisabled={formatCrumb(crumb)?.length <= 12}
                  >
                    {isClickableCrumb(crumb, index) ? (
                      <BreadcrumbLink
                        onClick={() => {
                          navigate(`/admin${formatCrumbLink(crumb)}`);
                        }}
                      >
                        {formatCrumb(crumb)?.length > 12
                          ? formatCrumb(crumb).slice(0, 12) + "..."
                          : formatCrumb(crumb)}
                      </BreadcrumbLink>
                    ) : (
                      <Text>
                        {formatCrumb(crumb)?.length > 12
                          ? formatCrumb(crumb).slice(0, 12) + "..."
                          : formatCrumb(crumb)}
                      </Text>
                    )}
                  </Tooltip>
                </BreadcrumbItem>
              ))}
            </Breadcrumb>
          )}
          {crumbs && (
            <Tooltip label={pageTitle} hasArrow isDisabled={pageTitle?.length <= 30}>
              <Text {...getStyles(["breadcumb", "title"])}>
                {pageTitle?.length > 30 ? `${pageTitle.slice(0, 30)}...` : pageTitle}
              </Text>
            </Tooltip>
          )}
        </VStack>
      </HStack>
      <Button
        size="sm"
        variant="outline"
        borderColor="gray.200"
        color="gray.500"
        fontWeight="400"
        leftIcon={<FiSearch />}
        onClick={() => window.dispatchEvent(new Event(OPEN_GLOBAL_SEARCH))}
        ml="auto"
        mr={2}
        display={{ base: "none", md: "inline-flex" }}
        aria-label="Search pages"
      >
        Search pages
        <Kbd ml={3} fontSize="10px">{isMac() ? "⌘ K" : "Ctrl K"}</Kbd>
      </Button>
      <IconButton
        size="sm"
        variant="ghost"
        icon={<FiSearch />}
        aria-label="Search pages"
        onClick={() => window.dispatchEvent(new Event(OPEN_GLOBAL_SEARCH))}
        display={{ base: "inline-flex", md: "none" }}
        ml="auto"
      />
      {user && <MovesWaiting />}
      {user && <ScanBox />}
      <HStack spacing={{ base: 2, md: 4 }}>
        {/* WhatsApp Web (QR): shown only when the server is set to it, to a user who may change settings */}
        {user && <WhatsAppConnect />}
        {user && hasNotificationPermission() && (
          <Box display="flex" alignItems="center">
            <Popover placement="bottom-end">
              <PopoverTrigger>
                <Box position="relative" display="inline-block">
                  <IconButton 
                    aria-label="Notifications" 
                    icon={<FaBell />} 
                    size="sm" 
                    variant="outline" 
                    colorScheme="gray" 
                    borderColor="#4C585B"
                    bg="white"
                    borderRadius="full"
                  />
                  {unreadNotifications.length > 0 && (
                    <Badge 
                      colorScheme="red" 
                      borderRadius="full" 
                      position="absolute" 
                      top="-4px" 
                      right="-4px" 
                      fontSize="0.6em" 
                      px={1.5}
                      border="1px solid white"
                    >
                      {unreadNotifications.length}
                    </Badge>
                  )}
                </Box>
              </PopoverTrigger>
              <PopoverContent w="350px" shadow="xl" borderColor="gray.200" zIndex={2000}>
                <PopoverArrow />
                <PopoverHeader fontWeight="bold" borderBottomWidth="1px" bg="gray.50" fontSize="sm">
                  Notifications
                </PopoverHeader>
                <PopoverBody maxH="350px" overflowY="auto" p={0}>
                  {unreadNotifications.length === 0 ? (
                    <Text p={4} textAlign="center" color="gray.500" fontSize="sm">No new notifications</Text>
                  ) : (
                    <VStack align="stretch" spacing={0} divider={<Divider />}>
                      {unreadNotifications.map((notif, idx) => {
                        const num = notif.artWorkId?.artWorkNumber || notif.artWorkId?.artWorkNo || "-";
                        const prodName = notif.artWorkId?.product?.productName || "Unknown Product";
                        const isRejected = notif.type === 'Rejected';
                        const isApproved = notif.type === 'Approved';
                        const dateStr = notif.createdAt 
                          ? formatDateTimeForDisplay(notif.createdAt) 
                          : '-';
                        return (
                          <Box 
                            key={`${notif._id}-${idx}`} 
                            p={3} 
                            cursor="pointer"
                            _hover={{ bg: "gray.50" }}
                            onClick={async () => {
                              try {
                                await markNotificationRead(notif._id);
                              } catch (err) {
                                console.error("Failed to mark notification as read", err);
                              }
                              navigate(`/admin/art-work?viewId=${notif.artWorkId?._id}`);
                            }}
                          >
                            <Flex justify="space-between" align="center">
                              <Text fontSize="xs" fontWeight="bold" color={isRejected ? "red.600" : isApproved ? "green.600" : "orange.500"}>
                                {notif.type}
                              </Text>
                              <Text fontSize="2xs" color="gray.400">{dateStr}</Text>
                            </Flex>
                            <Text fontSize="sm" color="gray.700" mt={1}>
                              Artwork No: <strong>{num}</strong>
                            </Text>
                            <Text fontSize="xs" color="gray.500">
                              Product: {prodName}
                            </Text>
                          </Box>
                        );
                      })}
                    </VStack>
                  )}
                </PopoverBody>
              </PopoverContent>
            </Popover>
          </Box>
        )}
      {user ? (
        <>
          {/* Trigger: Avatar + Name */}
          <Button bg="transparent" onClick={onOpen} p={2} minW="auto">
            <HStack spacing={2}>
              <Text
                fontSize="13px"
                lineHeight={0}
                color="#4C585B"
                // On a phone the photo alone: the bar has to hold Search, Scan and the bell at 390 px
                display={{ base: "none", sm: "flex" }}
              >
               Hello,&nbsp;
                <Box as="span" fontWeight="bold">
                  {user.name}
                </Box>
              </Text>
              <Avatar
                src={user.profileImage ? `${photoUrl}/${user.profileImage}` : undefined}
                name={user.name}
                background="#1BC5BD"
                height="33px"
                width="33px"
                rounded="md"
              />
            </HStack>
          </Button>

          {/* Drawer from right */}
          <Drawer placement="right" onClose={onClose} isOpen={isOpen}>
            <DrawerOverlay />
            <DrawerContent>
              <DrawerCloseButton />
              <DrawerHeader
                color="#3F4254"
                fontSize="18px"
                fontWeight="semibold"
              >
                User Profile
              </DrawerHeader>
              <DrawerBody>
                <VStack align="stretch" spacing={6}>
                  {/* Profile Card */}
                  <Box
                    display={{ base: "block", md: "flex" }}
                    borderRadius="md"
                    w="100%"
                  >
                    <Box
                      flexShrink={0}
                      bg="gray.100"
                      display="flex"
                      alignItems="center"
                      justifyContent="center"
                      p={0}
                      borderRadius={"md"}
                    >
                      {user.profileImage ? (
                        <Image
                          src={`${photoUrl}/${user.profileImage}`}
                          // alt="Profile Image"
                          objectFit="cover"
                          borderRadius="md"
                          w={{ base: "100%", md: "100px" }}
                          h={{ base: "180px", md: "100px" }}
                        />
                      ) : (
                        <Box
                          bg="gray.300"
                          borderRadius="md"
                          w={{ base: "100%", md: "100px" }}
                          h={{ base: "180px", md: "100px" }}
                          display="flex"
                          alignItems="center"
                          justifyContent="center"
                          color="gray.600"
                        >
                          No Image
                        </Box>
                      )}
                    </Box>

                    <Box p={1} flex="1">
                      <Text fontSize="md" fontWeight="bold" color="gray.700">
                        {user.name}
                      </Text>
                      <HStack alignItems="center" mt={1}>
                        <Icon as={IoMdMail} color="gray.500" boxSize={4} />
                        <Text
                          fontSize="sm"
                          color="#B5B5C3"
                          _hover={{ color: "#7E8299" }}
                        >
                          {user.email}
                        </Text>
                      </HStack>

                      <Button
                        mt={4}
                        bg="#275B9B"
                        color="white"
                        size="sm"
                        _hover={{ bg: "#1E4780" }}
                        onClick={signout}
                      >
                        Sign Out
                      </Button>
                    </Box>
                  </Box>

                  {/* Divider */}
                  <Divider />

                  {/* Menu Item: My Profile */}
                  <Box
                    display="flex"
                    alignItems="center"
                    gap={2}
                    p={1}
                    borderRadius="md"
                    _hover={{ bg: "gray.100", cursor: "pointer" }}
                    onClick={() => {
                      navigate(`/admin/profile`);
                      onClose();
                    }}
                  >
                    <Box
                      bg="#F3F6F9"
                      p={2}
                      borderRadius="md"
                      display="flex"
                      justifyContent="center"
                      alignItems="center"
                    >
                      <IoIosDocument size="20px" color="#1BC5BD" />
                    </Box>

                    <Box>
                      <Text
                        fontSize="sm"
                        fontWeight="semibold"
                        color="gray.800"
                      >
                        My Profile
                      </Text>
                      <Text fontSize="sm" color="#B5B5C3">
                        Account Settings and more
                      </Text>
                    </Box>
                  </Box>
                </VStack>
              </DrawerBody>
            </DrawerContent>
          </Drawer>
        </>
      ) : (
        <Button
          onClick={() => {
            authService.logout().then(() => {
              window.location.reload();
            }).catch(() => {
              window.location.reload();
            });
          }}
        >
          Sign In
        </Button>
      )}
      </HStack>
    </Stack>
  );
}
