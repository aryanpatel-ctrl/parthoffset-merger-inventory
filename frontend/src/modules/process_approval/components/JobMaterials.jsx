import { useEffect, useState } from "react";
import { Box, Table, Tbody, Td, Text, Th, Thead, Tr } from "@chakra-ui/react";
import apiClient from "../../../api/client";
import { formatNumber } from "../../../shared/doc/format.js";
import LoadProblem from "../../../shared/doc/LoadProblem";

const figure = (n, uom) => `${formatNumber(n)} ${uom}`;

/**
 * What a job needs from the store, live (owner 2026-11-05): needed, issued, held for it, free in the store, and what is
 * short. Paper, inks and what is typed on its Job Card; nothing here is worked out on the screen. The Production Job's
 * Required Items; the Job Card itself shows JobCardMaterials (no stock figures, owner 2026-11-17)
 */
export default function JobMaterials({ jobCardId }) {
  const [materials, setMaterials] = useState(null);
  const [failed, setFailed] = useState(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!jobCardId) return undefined;
    let live = true;
    apiClient.get(`/job-card-generate/${jobCardId}/full-details`)
      .then((res) => { if (live) { setMaterials(res?.data?.materials?.materials ?? []); setFailed(null); } })
      // Said, with Try again: a failed read is not "no material"
      .catch((err) => { if (live) setFailed(err); });
    return () => { live = false; };
  }, [jobCardId, tries]);

  if (failed) return <LoadProblem what="the material for this job" error={failed} onRetry={() => setTries((n) => n + 1)} my={4} />;
  if (!materials?.length) return null;
  return (
    <Box w="100%" border="1px solid #CBD5E0" borderRadius="md" p={3} my={4} overflowX="auto" data-testid="job-materials">
      <Text fontSize="sm" fontWeight="600" mb={1}>Material for this job</Text>
      <Table size="sm">
        <Thead>
          <Tr><Th>Item</Th><Th isNumeric>Needed</Th><Th isNumeric>Issued</Th><Th isNumeric>Held For This Job</Th><Th isNumeric>Free Stock</Th><Th isNumeric>Short</Th></Tr>
        </Thead>
        <Tbody>
          {materials.map((m) => (
            <Tr key={m.itemId} data-testid="job-material">
              <Td>{m.itemName}<Text as="span" fontSize="xs" color="fg.subtle"> · {m.itemCode}</Text></Td>
              <Td isNumeric>{figure(m.needed, m.uom)}</Td>
              <Td isNumeric>{figure(m.issued, m.uom)}</Td>
              <Td isNumeric>{figure(m.reserved, m.uom)}</Td>
              <Td isNumeric>{figure(m.free, m.uom)}</Td>
              <Td isNumeric color={m.short > 0 ? "indicator.red.fg" : undefined} fontWeight={m.short > 0 ? "semibold" : undefined}>{m.short > 0 ? figure(m.short, m.uom) : "-"}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </Box>
  );
}
