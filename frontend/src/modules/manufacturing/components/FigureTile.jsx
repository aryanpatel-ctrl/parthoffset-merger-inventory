import { Box, Text } from "@chakra-ui/react";

/** One figure over a list or a report: what it is, how many, in what */
export default function FigureTile({ label, value, unit = "sheets", colour = "#FFA800", testId }) {
  return (
    <Box bg="white" borderRadius="md" px={4} py={2} borderLeft={`4px solid ${colour}`} minW="170px" data-testid={testId}>
      <Text fontSize="0.7rem" color="gray.500">{label}</Text>
      <Text fontSize="1.1rem" fontWeight="bold">{Number(value ?? 0).toLocaleString("en-IN")} <Text as="span" fontSize="0.7rem" fontWeight="normal">{unit}</Text></Text>
    </Box>
  );
}
