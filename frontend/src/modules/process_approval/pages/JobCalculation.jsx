import { useEffect, useState } from "react";
import { Badge, Box, HStack, ListItem, Table, Tbody, Td, Text, Th, Thead, Tr, UnorderedList, VStack } from "@chakra-ui/react";
import apiClient from "../../../api/client";

const STATE = { approved: ["Approved", "green"], review: ["Needs review", "orange"] };
const when = (at) => new Date(at).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
const pdfWords = (i) => [i.front && `front ${i.front.fileName}`, i.back && `back ${i.back.fileName}`].filter(Boolean).join(", ") || "none";

/**
 * The job's material calculation as it was frozen: what it came from and what it asks, shared and by product. A change of
 * what it reads makes the next revision; the earlier ones stay. The calculation says what is needed; demand comes after it.
 */
export default function JobCalculation({ cardId }) {
  const [calc, setCalc] = useState(null);
  const [failed, setFailed] = useState("");

  useEffect(() => {
    if (!cardId) return undefined;
    let live = true;
    apiClient.get(`/job-card-generate/${cardId}/calculation`)
      .then((res) => { if (live) setCalc(res.data); })
      .catch((err) => { if (live) setFailed(err.response?.data?.message || err.message || "Could not read the job calculation"); });
    return () => { live = false; };
  }, [cardId]);

  if (failed) return <Text fontSize="xs" color="red.600">{failed}</Text>;
  const s = calc?.latest;
  if (!s) return null;
  const shared = s.lines.filter((l) => l.scope === "shared");
  const products = s.lines.filter((l) => l.scope === "product");
  const table = (lines, testId, withOrder) => (
    <Box w="100%" overflowX="auto">
      <Table size="sm" data-testid={testId}>
        <Thead><Tr>{[...(withOrder ? ["Order"] : []), "Material", "Operation", "Quantity", "Method", "From", "How"].map((h) => <Th key={h} px={2}>{h}</Th>)}</Tr></Thead>
        <Tbody>
          {lines.map((l, i) => (
            <Tr key={`${l.itemId}-${l.operation}-${l.orderNumber}-${i}`}>
              {withOrder && <Td px={2} fontSize="xs">{l.orderNumber}</Td>}
              <Td px={2} fontSize="xs">{l.itemName}</Td><Td px={2} fontSize="xs">{l.operationLabel || ""}</Td>
              <Td px={2} fontSize="xs" whiteSpace="nowrap">{`${Number(l.quantity).toLocaleString("en-IN")} ${l.uom}`}</Td>
              <Td px={2} fontSize="xs">{l.methodLabel}</Td><Td px={2} fontSize="xs">{l.source}</Td><Td px={2} fontSize="xs">{l.how}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
  return (
    <Box w="100%" mb={3} borderWidth="1px" borderRadius="md" p={2} data-testid="job-calculation">
      <VStack alignItems="flex-start" spacing={2}>
        <HStack flexWrap="wrap">
          <Text fontSize="sm" fontWeight="semibold">Job Calculation</Text>
          <Badge colorScheme={STATE[s.state]?.[1]} data-testid="calculation-state">{STATE[s.state]?.[0] || s.state}</Badge>
          <Text fontSize="xs" color="gray.600" data-testid="calculation-revision">{`Revision ${s.revision}, ${when(s.createdAt)}. Calculator version ${s.calculatorVersion}, Job Sheet revision ${s.sheetRevision}.`}</Text>
        </HStack>
        <Text fontSize="xs" color="gray.600">{`Imposed PDF: ${pdfWords(s.inputs)}.`}</Text>
        {!!s.unanswered.length && (
          <Box data-testid="calculation-unanswered">
            <Text fontSize="xs" color="orange.700">Not answered yet, and never guessed:</Text>
            <UnorderedList fontSize="xs" color="orange.700" ml={4}>{s.unanswered.map((n) => <ListItem key={n}>{n}</ListItem>)}</UnorderedList>
          </Box>
        )}
        <Text fontSize="xs" fontWeight="semibold">Shared, counted once</Text>
        {table(shared, "calculation-shared", false)}
        {!!products.length && <Text fontSize="xs" fontWeight="semibold">By product</Text>}
        {!!products.length && table(products, "calculation-products", true)}
        {s.shares.length > 1 && <Text fontSize="xs" color="gray.600" data-testid="calculation-shares">{`Each product's share of what is shared, for costing: ${s.shares.map((x) => `${x.orderNumber} ${x.sharePct}%`).join(", ")}`}</Text>}
        {!!s.notes.length && <UnorderedList fontSize="xs" color="gray.600" ml={4} data-testid="calculation-notes">{s.notes.map((n) => <ListItem key={n}>{n}</ListItem>)}</UnorderedList>}
        {calc.revisions.length > 1 && <Text fontSize="xs" color="gray.600" data-testid="calculation-history">{`Earlier: ${calc.revisions.slice(1).map((r) => `revision ${r.revision}`).join(", ")}`}</Text>}
      </VStack>
    </Box>
  );
}
