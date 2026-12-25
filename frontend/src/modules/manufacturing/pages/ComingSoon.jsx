import { Helmet } from "react-helmet";
import { useLocation } from "react-router-dom";
import { Badge, Box, Heading, HStack, Text, VStack } from "@chakra-ui/react";
import { comingSoonStep, MANUFACTURING_STEPS } from "../flowSteps";

/**
 * A Manufacturing menu page that is not built yet (owner 2026-12-24): its name, what it will do and its step in
 * the flow, so the menu already shows the whole flow and nothing opens a broken page
 */
export default function ComingSoon() {
  const slug = useLocation().pathname.replace(/\/+$/, "").split("/").pop();
  const step = comingSoonStep(slug);
  const name = step?.name || "This page";
  return (
    <Box data-testid="manufacturing-coming-soon" p={6}>
      <Helmet><title>{name} | Parthoffset</title></Helmet>
      <VStack align="start" spacing={3} bg="white" borderWidth="1px" borderColor="gray.200" borderRadius="md" p={6} maxW="640px">
        <HStack spacing={3}>
          <Heading size="md">{name}</Heading>
          <Badge colorScheme="purple" variant="subtle">Coming soon</Badge>
        </HStack>
        {step && <Text color="gray.700">{step.does}</Text>}
        {step && (
          <Text fontSize="sm" color="gray.500">
            Manufacturing step {step.step} of {MANUFACTURING_STEPS[MANUFACTURING_STEPS.length - 1].step}
          </Text>
        )}
      </VStack>
    </Box>
  );
}
