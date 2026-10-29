import {
  Box,
  VStack,
  Text,
  HStack,
  Icon,
  Link,
} from "@chakra-ui/react";
import { NavLink } from "react-router-dom";
import {
  FiHome,
  FiPackage,
  FiShoppingCart,
  FiBarChart2,
  FiSettings,
  FiClipboard,
  FiMail,
  FiFileText,
  FiCornerDownLeft,
  FiUpload,
  FiTruck,
  FiDownload,
  FiSearch,
  FiCheckCircle,
  FiBriefcase,
  FiPaperclip,
} from "react-icons/fi";

export default function InventoryNavbar({ current = "dashboard" }) {
  const menuItems = [
    { label: "Dashboard", icon: FiHome, link: "/admin/inventory/dashboard" },
    {
      label: "Material Requisition",
      icon: FiClipboard,
      link: "/admin/inventory/material-requisition",
    },
    {
      label: "Review",
      icon: FiCheckCircle,
      link: "/admin/inventory/review",
    },
    {
      label: "Vendor RFQ & Quote ",
      icon: FiMail,
      link: "/admin/inventory/vendor-rfq",
    },
    { label: "Purchase Order", icon: FiFileText, link: "/admin/inventory/purchase-order" },
    { label: "Purchase Return", icon: FiCornerDownLeft, link: "/admin/inventory/purchase-return" },
    {
      label: "Goods Receipt (GRN)",
      icon: FiPackage,
      link: "/admin/inventory/grn",
    },
    {
      label: "Material Issue ",
      icon: FiUpload,
      link: "/admin/inventory/material-issue",
    },
    {
      label: "Job Work OutWard ",
      icon: FiTruck,
      link: "/admin/manufacturing/job-work-outward",
    },
    {
      label: "Job Work Inward",
      icon: FiDownload,
      link: "/admin/manufacturing/job-work-inward",
    },
    {
      label: "Store",
      icon: FiSearch,
      link: "/admin/manufacturing/tracking",
    },
    {
      label: "Stock Adjustment",
      icon: FiSettings,
      link: "/admin/inventory/stock-adjustment",
    },
  ];

  return (
    <Box
      w="280px"
      h="100vh"
      position="fixed"
      bg="#1e3a8a"
      color="white"
      boxShadow="xl"
      p={0}
    >
      <Box
        textAlign="center"
        py={4}
        fontWeight="bold"
        fontSize="1.4em"
        borderBottom="1px solid #4f6fb8"
      >
        Inventory System
      </Box>

      <VStack align="stretch" spacing={0} mt={3}>
        {menuItems.map((item, i) => {
          return (
            <Link
              key={i}
              as={NavLink}
              to={item.link}
              _hover={{ textDecoration: "none" }}
              style={({ isActive }) => ({
                background: isActive ? "#2c5282" : "transparent",
              })}
            >
              <HStack
                spacing={3}
                px={5}
                py={3}
                _hover={{ bg: "#2c5282" }}
                borderRadius="md"
              >
                <Icon as={item.icon} boxSize={5} />
                <Text fontSize="0.95em">
                  {item.label}
                </Text>
              </HStack>
            </Link>
          );
        })}
      </VStack>
    </Box>
  );
}
