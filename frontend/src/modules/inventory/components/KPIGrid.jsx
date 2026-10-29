/**
 * KPIGrid - Container for KPI cards with responsive layout
 * Displays a row of KPI cards above listing tables
 */
import React from "react";
import { SimpleGrid, Box, Skeleton, SkeletonText } from "@chakra-ui/react";
import KPICard from "./KPICard";

/**
 * KPIGrid Component
 * @param {Array} kpis - Array of KPI objects with { label, value, subtext, colorScheme, icon, trend, trendValue, onClick }
 * @param {boolean} loading - Show loading skeletons
 * @param {number} columns - Number of columns (default: auto based on kpis length)
 */
const KPIGrid = ({ kpis = [], loading = false, columns = null }) => {
  // Calculate columns based on number of KPIs
  const getColumns = () => {
    if (columns) return columns;
    const count = kpis.length;
    if (count <= 2) return { base: 1, sm: 2 };
    if (count <= 3) return { base: 1, sm: 2, md: 3 };
    if (count <= 4) return { base: 1, sm: 2, md: 4 };
    if (count <= 5) return { base: 2, sm: 3, md: 5 };
    return { base: 2, sm: 3, md: 4, lg: 6 };
  };

  if (loading) {
    return (
      <SimpleGrid columns={getColumns()} spacing={3} mb={4}>
        {[1, 2, 3, 4].map((i) => (
          <Box
            key={i}
            bg="white"
            borderRadius="xl"
            p={4}
            border="1px solid"
            borderColor="gray.200"
          >
            <Skeleton height="12px" width="60%" mb={3} />
            <Skeleton height="28px" width="40%" mb={2} />
            <Skeleton height="10px" width="80%" />
          </Box>
        ))}
      </SimpleGrid>
    );
  }

  if (kpis.length === 0) {
    return null;
  }

  return (
    <SimpleGrid columns={getColumns()} spacing={3} mb={4}>
      {kpis.map((kpi, index) => (
        <KPICard
          key={kpi.key || index}
          label={kpi.label}
          value={kpi.value}
          subtext={kpi.subtext}
          colorScheme={kpi.colorScheme}
          icon={kpi.icon}
          trend={kpi.trend}
          trendValue={kpi.trendValue}
          onClick={kpi.onClick}
        />
      ))}
    </SimpleGrid>
  );
};

export default KPIGrid;
