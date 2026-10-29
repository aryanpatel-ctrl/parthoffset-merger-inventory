// src/layouts/InventoryLayout.jsx
import React from "react";
import { Box, Flex } from "@chakra-ui/react";
import InventoryNavbar from "../components/topbar/InventoryNavbar";
import { Outlet } from "react-router-dom";

export function InventoryLayout() {
  return (
    <Flex bg="#f5f7fa" minH="100vh">
      {/* ✅ Sidebar */}
      <Box position="relative" zIndex={1500}>
        <InventoryNavbar />
      </Box>

      {/* ✅ Main Content Area */}
      <Box flex="1" ml="280px" p={6}>
        <Outlet />
      </Box>
    </Flex>
  );
}
