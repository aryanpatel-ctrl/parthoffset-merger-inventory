import { useEffect, useState } from "react";
import { Badge, Box, HStack, Table, Tbody, Td, Text, Th, Thead, Tr, VStack } from "@chakra-ui/react";
import apiClient from "../../../api/client";

const number = (n) => Number(n || 0).toLocaleString("en-IN");
const STATES = { open: ["Open", "blue"], released: ["Released", "green"], in_production: ["In production", "green"], produced: ["Produced", "green"], complete: ["Complete", "gray"], cancelled: ["Cancelled", "red"] };
const steps = (list) => list.map((o) => `${o.label}${o.side ? ` (${o.side})` : ""}`).join(" → ");
const size = (p) => (p.separatedWidthIn === null ? "" : `${p.separatedWidthIn} × ${p.separatedLengthIn}, ${p.separatedSheetsPerParent} from a printed sheet`);

/**
 * A ganged Job Card is the shared print run: paper, ink, plates, printing and separation, counted once. Each product has
 * its own Job Card, shown here with its order, ArtWork and stream. They move with the print run. A card of one product
 * shows nothing here: it is that product's Job Card.
 */
export default function ProductJobCards({ cardId }) {
  const [cards, setCards] = useState([]);
  const [failed, setFailed] = useState("");

  useEffect(() => {
    if (!cardId) return undefined;
    let live = true;
    apiClient.get(`/job-card-generate/${cardId}/products`)
      .then((res) => { if (live) setCards(res.data); })
      .catch((err) => { if (live) setFailed(err.response?.data?.message || err.message || "Could not read the product Job Cards"); });
    return () => { live = false; };
  }, [cardId]);

  if (failed) return <Text fontSize="xs" color="red.600">{failed}</Text>;
  if (!cards.length) return null;
  const first = cards[0];
  return (
    <Box w="100%" mb={3} borderWidth="1px" borderRadius="md" p={2} data-testid="product-cards">
      <VStack alignItems="flex-start" spacing={2}>
        <HStack flexWrap="wrap">
          <Text fontSize="sm" fontWeight="semibold">Product Job Cards</Text>
          <Text fontSize="xs" color="gray.600">{`This Job Card is the shared print run of ${first.gangJob}. Paper, ink, plates and printing are counted once, here.`}</Text>
        </HStack>
        {first.shared.length ? <Text fontSize="xs" data-testid="shared-steps">{`Shared: ${steps(first.shared)}`}</Text> : <Text fontSize="xs" color="orange.700" data-testid="plan-blocks">{`Steps not planned yet: ${first.planBlocks.join(". ") || "check its routing"}`}</Text>}
        <Box w="100%" overflowX="auto">
          <Table size="sm">
            <Thead><Tr>{["Job Card", "State", "Order", "Client", "Product", "ArtWork", "UPS", "Planned", "Separated Sheet", "Pieces In One Pack", "Its Stream"].map((h) => <Th key={h} px={2}>{h}</Th>)}</Tr></Thead>
            <Tbody>
              {cards.map((p) => (
                <Tr key={p._id} data-testid={`card-${p.number}`}>
                  <Td px={2} fontSize="xs" whiteSpace="nowrap">{p.number}</Td>
                  <Td px={2}><Badge colorScheme={STATES[p.status]?.[1]}>{STATES[p.status]?.[0] || p.status}</Badge></Td>
                  <Td px={2} fontSize="xs">{p.orderNumber}</Td><Td px={2} fontSize="xs">{p.clientName}</Td><Td px={2} fontSize="xs">{p.productName}</Td>
                  <Td px={2} fontSize="xs">{[p.artworkNumber, p.artworkRevision].filter(Boolean).join(" ")}</Td>
                  <Td px={2} fontSize="xs">{p.ups}</Td><Td px={2} fontSize="xs">{number(p.productionQty)}</Td>
                  <Td px={2} fontSize="xs">{size(p)}</Td><Td px={2} fontSize="xs">{p.piecesPerPack ?? ""}</Td><Td px={2} fontSize="xs">{steps(p.stream)}</Td>
                </Tr>
              ))}
            </Tbody>
          </Table>
        </Box>
      </VStack>
    </Box>
  );
}
