import { Box, HStack, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";

const CHIP = { Cyan: "#00AEEF", Magenta: "#EC008C", Yellow: "#FFF200", Black: "#000000" };
const kg = (n) => Number(n || 0).toFixed(3);

/** The Kg of each plate, as the server worked them out: the Job Sheet's and the Job Card's ink calculator show the same */
export default function InkResult({ plan }) {
  const rows = plan?.rows ?? [];
  const showSide = (plan?.sidesRead?.length ?? 0) > 1;
  return (
    <>
      <Box overflowX="auto" mt={2}>
        <Table size="sm" data-testid="ink-table">
          <Thead>
            <Tr>
              {showSide && <Th px={2}>Side</Th>}
              <Th px={2}>Plate</Th>
              <Th px={2}>Ink in the master</Th>
              <Th px={2} isNumeric>Coverage</Th>
              <Th px={2} isNumeric>Kg</Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.map((r) => (
              <Tr key={`${r.side}-${r.plate}`}>
                {showSide && <Td px={2} fontSize="xs" textTransform="capitalize">{r.side}</Td>}
                <Td px={2} fontSize="xs">
                  <HStack spacing={2}>
                    <Box w="10px" h="10px" border="1px solid #A0AEC0" bg={CHIP[r.plate] || "transparent"} />
                    <Text>{r.plate}</Text>
                  </HStack>
                </Td>
                <Td px={2} fontSize="xs">{r.itemName || <Text as="span" color="red.600">Not found</Text>}</Td>
                <Td px={2} fontSize="xs" isNumeric>{Number(r.coveragePct).toFixed(2)}%</Td>
                <Td px={2} fontSize="xs" isNumeric>{kg(r.kg)}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </Box>
      <Text fontSize="sm" fontWeight="600" mt={2} data-testid="ink-total">Total {kg(plan.totalKg)} Kg</Text>
      <Text fontSize="xs" color="gray.600">
        {plan.sheets > 0
          ? `${Number(plan.sheets).toLocaleString("en-IN")} sheets at ${plan.gsm} g/m² (${plan.paper} paper)`
          : "Enter each row's UPS and production to work out the Kg"}
        {plan.spotMinimumKg > 0 ? `. Pantone press minimum ${plan.spotMinimumKg} Kg` : ""}
      </Text>
      {(plan.skipped ?? []).map((note) => <Text key={note} fontSize="xs" color="orange.700" mt={1}>{note}</Text>)}
    </>
  );
}
