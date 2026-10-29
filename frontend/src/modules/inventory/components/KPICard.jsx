/**
 * KPICard - Displays a single KPI metric
 * Used on listing pages to show summary statistics
 */
import React from "react";
import { Box, Text, Flex, Icon } from "@chakra-ui/react";
import { FiTrendingUp, FiTrendingDown, FiMinus } from "react-icons/fi";

// Helper to check if icon is a React component/element
const isReactIcon = (icon) => {
  return React.isValidElement(icon) || typeof icon === 'function' || (icon && icon.$$typeof);
};

// Color schemes for different KPI types
const COLOR_SCHEMES = {
  teal: {
    bg: "linear-gradient(135deg, #0d9488 0%, #14b8a6 100%)",
    iconBg: "rgba(255,255,255,0.2)",
    text: "white",
    subtext: "rgba(255,255,255,0.8)",
  },
  blue: {
    bg: "linear-gradient(135deg, #2563eb 0%, #3b82f6 100%)",
    iconBg: "rgba(255,255,255,0.2)",
    text: "white",
    subtext: "rgba(255,255,255,0.8)",
  },
  warn: {
    bg: "linear-gradient(135deg, #f59e0b 0%, #fbbf24 100%)",
    iconBg: "rgba(255,255,255,0.2)",
    text: "white",
    subtext: "rgba(255,255,255,0.8)",
  },
  red: {
    bg: "linear-gradient(135deg, #dc2626 0%, #ef4444 100%)",
    iconBg: "rgba(255,255,255,0.2)",
    text: "white",
    subtext: "rgba(255,255,255,0.8)",
  },
  green: {
    bg: "linear-gradient(135deg, #059669 0%, #10b981 100%)",
    iconBg: "rgba(255,255,255,0.2)",
    text: "white",
    subtext: "rgba(255,255,255,0.8)",
  },
  purple: {
    bg: "linear-gradient(135deg, #7c3aed 0%, #8b5cf6 100%)",
    iconBg: "rgba(255,255,255,0.2)",
    text: "white",
    subtext: "rgba(255,255,255,0.8)",
  },
  gray: {
    bg: "white",
    iconBg: "#f1f5f9",
    text: "#1e293b",
    subtext: "#64748b",
    border: "1px solid #e2e8f0",
  },
};

/**
 * KPICard Component
 * @param {string} label - KPI label (e.g., "Total MRNs")
 * @param {string|number} value - KPI value (e.g., "24" or 24)
 * @param {string} subtext - Optional description (e.g., "This month")
 * @param {string} colorScheme - Color theme: "teal" | "blue" | "warn" | "red" | "green" | "purple" | "gray"
 * @param {ReactNode} icon - Optional icon component
 * @param {string} trend - Optional trend: "up" | "down" | "neutral"
 * @param {string} trendValue - Optional trend value (e.g., "+12%")
 * @param {Function} onClick - Optional click handler
 */
const KPICard = ({
  label,
  value,
  subtext,
  colorScheme = "gray",
  icon = null,
  trend = null,
  trendValue = null,
  onClick = null,
}) => {
  const colors = COLOR_SCHEMES[colorScheme] || COLOR_SCHEMES.gray;
  const isClickable = !!onClick;

  const getTrendIcon = () => {
    switch (trend) {
      case "up":
        return FiTrendingUp;
      case "down":
        return FiTrendingDown;
      default:
        return FiMinus;
    }
  };

  const getTrendColor = () => {
    if (colorScheme !== "gray") return "rgba(255,255,255,0.9)";
    switch (trend) {
      case "up":
        return "#10b981";
      case "down":
        return "#ef4444";
      default:
        return "#64748b";
    }
  };

  return (
    <Box
      bg={colors.bg}
      border={colors.border || "none"}
      borderRadius="xl"
      p={4}
      minW="160px"
      cursor={isClickable ? "pointer" : "default"}
      onClick={onClick}
      transition="all 0.2s"
      _hover={
        isClickable
          ? {
              transform: "translateY(-2px)",
              boxShadow: "lg",
            }
          : {}
      }
      boxShadow="sm"
    >
      <Flex justify="space-between" align="flex-start" mb={2}>
        <Text
          fontSize="xs"
          fontWeight="600"
          color={colors.subtext}
          textTransform="uppercase"
          letterSpacing="0.5px"
        >
          {label}
        </Text>
        {icon && (
          <Box
            bg={colors.iconBg}
            p={1.5}
            borderRadius="md"
            display="flex"
            alignItems="center"
            justifyContent="center"
          >
            {isReactIcon(icon) ? (
              React.isValidElement(icon) ? icon : <Icon as={icon} boxSize={4} color={colors.text} />
            ) : (
              <Text fontSize="md">{icon}</Text>
            )}
          </Box>
        )}
      </Flex>

      <Text
        fontSize="2xl"
        fontWeight="800"
        color={colors.text}
        lineHeight="1"
        mb={1}
      >
        {value}
      </Text>

      <Flex align="center" gap={2}>
        {subtext && (
          <Text fontSize="xs" color={colors.subtext}>
            {subtext}
          </Text>
        )}
        {trend && trendValue && (
          <Flex align="center" gap={0.5}>
            <Icon as={getTrendIcon()} boxSize={3} color={getTrendColor()} />
            <Text fontSize="xs" fontWeight="600" color={getTrendColor()}>
              {trendValue}
            </Text>
          </Flex>
        )}
      </Flex>
    </Box>
  );
};

export default KPICard;
