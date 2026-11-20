import { useEffect, useState } from "react";
import { Box, SimpleGrid, Spinner, Table, Tbody, Td, Text, Th, Thead, Tr, VStack } from "@chakra-ui/react";
import apiClient from "../../../../api/client";
import { forOf, PATH, REQUIRED, WHEN_ASKED } from "./routingShared";

const Field = ({ label, children }) => (
  <Box>
    <Text fontSize="xs" color="gray.500" fontWeight="600">{label}</Text>
    <Text fontSize="sm">{children || "-"}</Text>
  </Box>
);

/**
 * One routing, read only (the list's View, owner 2026-11-17): what it is for, its plant, and its operations in order with
 * whether each is required or only when the SOB asks, and the work centre a step keeps
 */
export default function RoutingView({ id }) {
  const [routing, setRouting] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    let live = true;
    setRouting(null);
    setError(null);
    apiClient.get(`${PATH}/${id}`)
      .then((res) => { if (live) setRouting(res.data); })
      .catch((err) => { if (live) setError(err.message || "Could not open the routing"); });
    return () => { live = false; };
  }, [id]);

  if (error) return <Text fontSize="sm" color="red.500">{error}</Text>;
  if (!routing) return <Spinner size="sm" />;
  return (
    <VStack alignItems="stretch" spacing={4} data-testid={routing.standard ? "standard-routing" : "routing-view"}>
      <SimpleGrid columns={{ base: 1, md: 3 }} spacing={4}>
        <Field label="For">{forOf(routing)}</Field>
        <Field label="Plant">{routing.plantName}</Field>
        <Field label="Routing Status">{routing.status === 1 ? "Active" : "Inactive"}</Field>
      </SimpleGrid>
      {routing.standard && (
        <Text fontSize="sm" color="gray.600">The plant&apos;s standard routing: every job without its product&apos;s or category&apos;s own takes it. It is kept by the Process Master.</Text>
      )}
      <Table size="sm">
        <Thead><Tr>{["#", "Operation", "Runs", "Work centre"].map((h) => <Th key={h}>{h}</Th>)}</Tr></Thead>
        <Tbody>
          {routing.steps.map((s) => (
            <Tr key={s.seq}><Td>{s.seq}</Td><Td>{s.label}</Td><Td>{s.required ? REQUIRED : WHEN_ASKED}</Td><Td>{s.workCentreName || "-"}</Td></Tr>
          ))}
        </Tbody>
      </Table>
    </VStack>
  );
}
